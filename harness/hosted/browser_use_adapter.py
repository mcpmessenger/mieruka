"""browser_use_adapter.py — the Browser Use stack: one hosted task through the browser-use Agent (pinned 1.0.9).

    python browser_use_adapter.py <out.json>          job spec + the model key arrive as one JSON object on stdin
    python browser_use_adapter.py --smoke <out.json>  box check: imports, tokenizer, local browser, target, model API

Runs on the runner box as the runner user, from its own directory holding an empty .env (browser-use loads the
first .env it finds upward of the working directory), with ANONYMIZED_TELEMETRY=false. The browser is a local
Chromium started here with a CDP port; the Agent attaches to it (never Browser Use's cloud browser), and the
model is always the run's provider and model with the visitor's key passed to the client as an argument (never
Browser Use's cloud model, never an environment variable). The key is read from stdin and never written.

What this writes (no key): the run status, the agent's own claim, per-model-call usage from the run transcript,
each tool call's name, arguments and returned text (the harness counts them with its tokenizer), screenshot
counts and sizes, the cap that stopped the run if one did, and the final page state read from the browser over
CDP after the agent stops (location.href + document.body.innerText: the verifier's page-state/v2 input).

Caps (checked by the wrapper model before every model request, as the harness agent checks them):
    tokens     model tokens so far (provider usage) and served tokens so far (tool name + arguments in,
               returned text out, cl100k_base) each against the cap
    turns      model requests: max_steps, and the wrapper refuses a request past it (browser-use may add a
               delivery repair after its last step)
    wall clock run(timeout=...), plus the supervisor's process kill as a backstop
"""
import asyncio, json, os, subprocess, sys, tempfile, time, urllib.request

os.environ['ANONYMIZED_TELEMETRY'] = 'false'          # before browser_use is imported: no telemetry thread, no files

TOOL = 'browser_use_adapter'


def log(*a):
    print(f'[{TOOL}]', *a, file=sys.stderr, flush=True)


def tokenizer():
    import tiktoken                                    # cl100k_base, the harness tokenizer (harness/counter.js)
    enc = tiktoken.get_encoding('cl100k_base')        # offline on the box: TIKTOKEN_CACHE_DIR is warmed at build
    return lambda s: len(enc.encode(s, disallowed_special=())) if s else 0


# ── the local browser ────────────────────────────────────────────────────────────────────────────────────────
CHROMIUM_START_S = 60


def start_chromium(path, port):
    """Chromium with a CDP port on 127.0.0.1 (the default address). Its stderr goes to a file, so a start that
    fails says why: the error text is part of the exception (and of the check record)."""
    prof = tempfile.mkdtemp(prefix='bu-chrome-')
    err_path = os.path.join(prof, 'chromium-stderr.log')
    err = open(err_path, 'wb')
    started = time.monotonic()
    p = subprocess.Popen([path, '--headless=new', '--no-sandbox', f'--remote-debugging-port={port}',
                          f'--user-data-dir={prof}', '--no-first-run', '--no-default-browser-check', 'about:blank'],
                         stdout=subprocess.DEVNULL, stderr=err)
    exited = None
    while time.monotonic() - started < CHROMIUM_START_S:
        try:
            urllib.request.urlopen(f'http://127.0.0.1:{port}/json/version', timeout=2)
            p.started_s = round(time.monotonic() - started, 1)
            return p
        except Exception:
            exited = p.poll()
            if exited is not None:
                break
            time.sleep(0.25)
    if exited is None:
        p.kill()
    err.close()
    try:
        tail = open(err_path, 'rb').read()[-3000:].decode('utf-8', 'replace').strip()
    except OSError:
        tail = ''
    how = f'exited with code {exited}' if exited is not None else f'no CDP endpoint after {CHROMIUM_START_S} s'
    raise RuntimeError(f'the local Chromium did not start its CDP endpoint ({how}; {path}). Chromium stderr: {tail or "(empty)"}')


async def cdp_eval(port, expression, navigate=None):
    """One expression on the first http(s) page target (or a fresh page navigated to `navigate`), by value."""
    import websockets
    targets = json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json', timeout=5))
    page = next((t for t in targets if t.get('type') == 'page' and str(t.get('url', '')).startswith('http')), None)
    if navigate:
        page = next((t for t in targets if t.get('type') == 'page'), None)
    if not page:
        return None
    async with websockets.connect(page['webSocketDebuggerUrl'], max_size=2 ** 26) as ws:
        n = 0

        async def send(method, params):
            nonlocal n
            n += 1
            await ws.send(json.dumps({'id': n, 'method': method, 'params': params}))
            while True:
                m = json.loads(await ws.recv())
                if m.get('id') == n:
                    return m

        if navigate:
            await send('Page.enable', {})
            await send('Page.navigate', {'url': navigate})
            await asyncio.sleep(3)
        r = await send('Runtime.evaluate', {'expression': expression, 'returnByValue': True})
        return r.get('result', {}).get('result', {}).get('value')


PAGE_STATE = "JSON.stringify({url: location.href, text: (document.body ? document.body.innerText : '').slice(0, 200000)})"


# ── the model, with the caps ─────────────────────────────────────────────────────────────────────────────────
class CapReached(Exception):
    def __init__(self, cap, detail):
        super().__init__(f'{cap} reached: {detail}')
        self.cap = cap


def served_so_far(messages, ntok):
    from pydantic_ai.messages import ModelRequest, ModelResponse, ToolCallPart, ToolReturnPart
    served = 0
    for m in messages:
        if isinstance(m, ModelResponse):
            for p in m.parts:
                if isinstance(p, ToolCallPart):
                    served += ntok(f'{p.tool_name} {args_text(p.args)}')
        elif isinstance(m, ModelRequest):
            for p in m.parts:
                if isinstance(p, ToolReturnPart):
                    served += ntok(return_text(p.content))
    return served


def args_text(args):
    return args if isinstance(args, str) else json.dumps(args, ensure_ascii=False)


def return_text(content):
    items = content if isinstance(content, list) else [content]
    return '\n'.join(x if isinstance(x, str) else json.dumps(x, ensure_ascii=False, default=str) for x in items if not is_image(x))


def is_image(x):
    from pydantic_ai.messages import BinaryContent
    return isinstance(x, BinaryContent)


def capped_chat(provider, model, api_key, caps, ntok, state):
    """The provider's chat class, whose Pydantic AI model checks the caps before each request."""
    import browser_use
    from pydantic_ai.models.wrapper import WrapperModel
    base = {'google': browser_use.ChatGoogle, 'anthropic': browser_use.ChatAnthropic, 'openai': browser_use.ChatOpenAI}.get(provider)
    if base is None:
        raise ValueError(f'provider {provider} is not supported by the Browser Use stack')
    cap_tokens, max_turns = caps['tokens'], caps['maxTurns']

    class Capped(WrapperModel):
        async def request(self, messages, model_settings, model_request_parameters):
            served = served_so_far(messages, ntok)
            used = state['model_tokens']
            state['checks'].append({'request': state['requests'] + 1, 'modelTokens': used, 'servedTokens': served})
            if used > cap_tokens:
                raise CapReached(f'token cap ({cap_tokens:,} tokens)', f'{used} model tokens')
            if served > cap_tokens:
                raise CapReached(f'token cap ({cap_tokens:,} tokens)', f'{served} served tokens')
            if state['requests'] >= max_turns:
                raise CapReached(f'turn cap ({max_turns} model calls)', f"{state['requests']} model calls")
            state['requests'] += 1
            r = await super().request(messages, model_settings, model_request_parameters)
            state['model_tokens'] += (r.usage.input_tokens or 0) + (r.usage.output_tokens or 0)
            return r

    class Chat(base):
        def pydantic_model(self):
            return Capped(super().pydantic_model())

    return Chat(model, api_key=api_key)


# ── the transcript, measured ─────────────────────────────────────────────────────────────────────────────────
def transcript(messages):
    """Per model call: the provider's usage and the call's time. Per tool call: name, arguments, returned text,
    screenshots (count and bytes only) and its time. Counting is done by the harness (its tokenizer)."""
    from pydantic_ai.messages import ModelRequest, ModelResponse, ToolCallPart, ToolReturnPart
    calls, tools, pending, last_request_at = [], [], {}, None
    for m in messages:
        if isinstance(m, ModelRequest):
            for p in m.parts:
                if isinstance(p, ToolReturnPart):
                    c = pending.pop(p.tool_call_id, {'tool': p.tool_name, 'args': '', 'at': None})
                    items = p.content if isinstance(p.content, list) else [p.content]
                    imgs = [x for x in items if is_image(x)]
                    ms = int((p.timestamp - c['at']).total_seconds() * 1000) if c.get('at') and getattr(p, 'timestamp', None) else 0
                    tools.append({'tool': c['tool'], 'args': c['args'], 'text': return_text(p.content), 'images': len(imgs),
                                  'imageBytes': sum(len(x.data) for x in imgs), 'durationMs': max(ms, 0)})
            last_request_at = getattr(m, 'timestamp', None) or last_request_at
        elif isinstance(m, ModelResponse):
            u = m.usage
            calls.append({'input': u.input_tokens or 0, 'output': u.output_tokens or 0, 'cacheRead': u.cache_read_tokens or 0,
                          'details': {k: v for k, v in (u.details or {}).items() if isinstance(v, int)}, 'finish': m.finish_reason})
            for p in m.parts:
                if isinstance(p, ToolCallPart):
                    pending[p.tool_call_id] = {'tool': p.tool_name, 'args': args_text(p.args), 'at': m.timestamp}
    return calls, tools


def stopped_by(result, max_turns, timeout_s, error):
    if error and isinstance(error, CapReached):
        return error.cap
    text = (result.error or '') if result else ''
    for cap in ('token cap (', 'turn cap ('):
        if cap in text:
            return text[text.index(cap):text.index(')', text.index(cap)) + 1]
    if result is None:
        return None
    if result.status == 'timeout':
        return f'wall-clock cap ({round(timeout_s / 60)} min)'
    # browser-use labels a step-capped run "completed" (a forced delivery turn): the adapter records the cap
    if result.status == 'max_steps' or (result.status == 'completed' and result.steps >= max_turns):
        return f'turn cap ({max_turns} model calls)'
    return None


async def run_task(spec, api_key):
    import browser_use
    from browser_use import Agent, Browser
    ntok = tokenizer()
    caps = spec['caps']
    max_turns, timeout_s = int(caps['maxTurns']), max(30.0, caps['wallClockMs'] / 1000 - 30)
    port = int(spec.get('cdpPort', 9335))
    out = {'adapter': TOOL, 'browserUse': browser_use.__version__ if hasattr(browser_use, '__version__') else None, 'provider': spec['provider'], 'model': spec['model'],
           'maxSteps': max_turns, 'timeoutS': timeout_s}
    state = {'model_tokens': 0, 'requests': 0, 'checks': []}
    chrome = start_chromium(spec['chromiumPath'], port)
    result, error = None, None
    try:
        llm = capped_chat(spec['provider'], spec['model'], api_key, caps, ntok, state)
        task = f"Start page: {spec['url']}\nGoal: {spec['goal']}"
        agent = Agent(task, llm, browser=Browser(cdp_url=f'http://127.0.0.1:{port}', keep_alive=True), judge=False)
        t0 = time.monotonic()
        try:
            result = await agent.run(max_steps=max_turns, timeout=timeout_s)
        except CapReached as e:
            error = e
        except Exception as e:                        # recorded, never swallowed: the receipt states it
            error = e
        out['wallS'] = round(time.monotonic() - t0, 1)
        if result is not None:
            calls, tools = transcript(result.messages)
            out.update({'status': result.status, 'agentSuccess': result.success, 'claim': (result.text or '')[:4000], 'steps': result.steps,
                        'error': result.error, 'modelCalls': calls, 'toolCalls': tools, 'usage': dict(result.usage)})
        else:
            out.update({'status': 'error', 'error': f'{type(error).__name__}: {error}'[:2000], 'modelCalls': [], 'toolCalls': [], 'usage': {}})
        out['stoppedBy'] = stopped_by(result, max_turns, timeout_s, error)
        out['capChecks'] = state['checks']
        try:
            v = await cdp_eval(port, PAGE_STATE)
            out['pageState'] = json.loads(v) if v else None
        except Exception as e:
            out['pageState'], out['pageStateError'] = None, str(e)[:500]
    finally:
        chrome.kill()
    return out


async def smoke(spec):
    """Box check without a model key: imports, offline tokenizer, local browser to the target, model API reached."""
    out = {'adapter': TOOL, 'checks': []}
    add = lambda name, ok, detail='': out['checks'].append({'check': name, 'ok': bool(ok), 'detail': str(detail)[:3500]})
    try:
        import browser_use, pydantic_ai
        add('import browser_use', True, getattr(browser_use, '__version__', '?') + ' / pydantic_ai ' + getattr(pydantic_ai, '__version__', '?'))
    except Exception as e:
        add('import browser_use', False, e)
        return out
    try:
        add('tokenizer offline (cl100k_base)', tokenizer()('hello world') == 2)
    except Exception as e:
        add('tokenizer offline (cl100k_base)', False, e)
    port = int(spec.get('cdpPort', 9335))
    try:
        chrome = start_chromium(spec['chromiumPath'], port)
        add('local Chromium with CDP', True, f'port open after {getattr(chrome, "started_s", "?")} s')
    except Exception as e:
        add('local Chromium with CDP', False, e)
        return out
    try:
        title = await cdp_eval(port, 'document.title', navigate=spec['url'])
        add(f"browser reaches {spec['url']}", bool(title), title)
        # the Agent itself, with a deliberately invalid key: it attaches, starts its REPL and makes one request
        from browser_use import Agent, Browser
        ntok = tokenizer()
        state = {'model_tokens': 0, 'requests': 0, 'checks': []}
        llm = capped_chat('google', spec.get('model', 'gemini-3.5-flash'), 'AIza' + 'X' * 35, {'tokens': 200000, 'maxTurns': 2}, ntok, state)
        agent = Agent(f"Start page: {spec['url']}\nGoal: read the page title.", llm, browser=Browser(cdp_url=f'http://127.0.0.1:{port}', keep_alive=True), judge=False)
        try:
            r = await agent.run(max_steps=2, timeout=90)
            err = r.error or ''
        except Exception as e:
            err = f'{type(e).__name__}: {e}'
        add('Agent runs and reaches the model API (invalid key refused by the provider)', 'API key not valid' in err or 'API_KEY_INVALID' in err, err[:300])
    finally:
        chrome.kill()
    return out


def main():
    args = sys.argv[1:]
    if args and args[0] == '--smoke':
        spec = json.loads(sys.stdin.read() or '{}')
        out = asyncio.run(smoke(spec))
        open(args[1], 'w', encoding='utf-8').write(json.dumps(out, indent=2))
        return
    payload = json.loads(sys.stdin.read())
    api_key = payload.pop('apiKey', '')
    try:
        out = asyncio.run(run_task(payload, api_key))
    except Exception as e:
        out = {'adapter': TOOL, 'status': 'error', 'error': f'{type(e).__name__}: {e}'[:2000], 'modelCalls': [], 'toolCalls': [], 'usage': {}, 'stoppedBy': None, 'pageState': None}
    text = json.dumps(out, ensure_ascii=False, default=str)
    if api_key:                                            # never write the key, nor a 12-character slice of it
        text = text.replace(api_key, '[redacted]')
        for i in range(0, max(len(api_key) - 11, 1), 6):
            text = text.replace(api_key[i:i + 12], '[redacted]')
    open(args[0], 'w', encoding='utf-8').write(text)


if __name__ == '__main__':
    main()
