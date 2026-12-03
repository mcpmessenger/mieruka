import fs from 'fs';
import { fillBuildScript, consoleText, buildStatus, manifestFromConsole } from '../infra/build-script.js';

const template = fs.readFileSync(new URL('../infra/box/build.sh', import.meta.url), 'utf8');
const url = 'https://mieruka-runs-1-us-east-1.s3.us-east-1.amazonaws.com/artifacts/images/abc.tar?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=$1$&x=%2F';

describe('image build script fill', () => {
  test('both assignment lines are filled, exactly; the header comment is untouched', () => {
    const out = fillBuildScript(template, { archiveUrl: url, gitCommit: 'deadbeef' });
    expect(out).toContain(`ARCHIVE_URL='${url}'`);            // $-patterns in the URL are not interpreted
    expect(out).toContain("GIT_COMMIT='deadbeef'");
    expect(out).not.toMatch(/^ARCHIVE_URL='__ARCHIVE_URL__'$/m);
    expect(out).toMatch(/^#.*__ARCHIVE_URL__/m);              // the comment that broke the first build stays a comment
  });
  test('a value with a quote or newline is refused (it would break out of the assignment)', () => {
    expect(() => fillBuildScript(template, { archiveUrl: "x' ; rm -rf / ; '", gitCommit: 'a' })).toThrow(/quotes or newlines/);
  });
  test('a template without the assignment line is refused', () => {
    expect(() => fillBuildScript('echo hi', { archiveUrl: 'u', gitCommit: 'c' })).toThrow(/has no line ARCHIVE_URL/);
  });
});

describe('manifest from the console', () => {
  const manifest = { builtAt: 'x', gitCommit: 'c'.repeat(40), versions: { glazyr: { version: '0.3.5' }, note: 'y'.repeat(1500) } };
  const b64 = Buffer.from(JSON.stringify(manifest)).toString('base64');
  const chunks = b64.match(/.{1,400}/g);
  const text = chunks.map((c, i) => `MIERUKA-BUILD-MANIFEST-PART ${i + 1} ${c}`).join('\r\n[noise]\r\n') + '\r\nMIERUKA-BUILD-OK\r\n';
  test('chunks reassemble to the manifest, with console noise between them', () => {
    expect(chunks.length).toBeGreaterThan(3);
    expect(manifestFromConsole(text)).toEqual(manifest);
  });
  test('a missing chunk gives null, never a partial manifest', () => {
    const missing = text.split('\r\n').filter(l => !l.startsWith('MIERUKA-BUILD-MANIFEST-PART 2 ')).join('\r\n');
    expect(manifestFromConsole(missing)).toBeNull();
  });
  test('the single-line form that the console cut at ~1 KB is not parsed as a manifest', () => {
    expect(manifestFromConsole('MIERUKA-BUILD-MANIFEST ' + b64.slice(0, 1364))).toBeNull();
  });
});

describe('Playwright browser path without PLAYWRIGHT_BROWSERS_PATH (acceptance run 3)', () => {
  test('the default path links to the installed browsers and the build fails if the runner cannot reach it', () => {
    expect(template).toMatch(/^ln -sfn \/opt\/mieruka\/ms-playwright \/home\/runner\/\.cache\/ms-playwright$/m);
    const check = template.slice(template.indexOf('PW_DEFAULT_CHROME='));
    expect(check).toMatch(/env -i HOME=\/home\/runner/);                    // the SDK's environment only
    expect(check.slice(0, check.indexOf('PW_DEFAULT_VERSION='))).not.toMatch(/PLAYWRIGHT_BROWSERS_PATH=/);
    expect(check).toMatch(/MIERUKA-BUILD-FAILED playwright default browser path/);
    expect(template.indexOf('ln -sfn /opt/mieruka/ms-playwright')).toBeLessThan(template.indexOf('step "manifest"'));
  });
});

describe('builder console reading', () => {
  test('decoded console text is used as is; base64 is decoded', () => {
    const text = 'boot...\nMIERUKA-BUILD-STEP node\n';
    expect(consoleText(text)).toBe(text);
    expect(consoleText(Buffer.from(text).toString('base64').replace(/\n/g, ''))).toBe(text);
  });
  test('the first build failure is recognised (the case the first orchestrator missed)', () => {
    const t = 'MIERUKA-BUILD-STEP packages\nMIERUKA-BUILD-STEP node\nMIERUKA-BUILD-FAILED line 39: curl -fsSL -o /tmp/mieruka.tar "${ARCHIVE_URL}"\n';
    expect(buildStatus(t)).toEqual({ result: 'failed', steps: ['packages', 'node'], line: 'MIERUKA-BUILD-FAILED line 39: curl -fsSL -o /tmp/mieruka.tar "${ARCHIVE_URL}"' });
    expect(buildStatus('MIERUKA-BUILD-STEP x\nMIERUKA-BUILD-OK\n').result).toBe('ok');
    expect(buildStatus('MIERUKA-BUILD-STEP x\n').result).toBeNull();
  });
});