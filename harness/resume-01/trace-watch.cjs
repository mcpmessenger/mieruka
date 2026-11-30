/**
 * trace-watch.cjs — runs inside WSL (Node 18). Streams every record appended
 * to any *.trace.jsonl in the trace directory as one JSON line on stdout:
 *   {"file":"<name>","line":<n>,"record":{...}}
 * Files that already exist at start are skipped to their current end, so only
 * new records are streamed. Polls every 50 ms (fs.watch is unreliable here).
 *
 *   node trace-watch.cjs [--dir /root/.glazyr/traces]
 */

const fs = require('fs');
const path = require('path');

const i = process.argv.indexOf('--dir');
const DIR = i !== -1 ? process.argv[i + 1] : path.join(process.env.GLAZYR_HOME || '/root/.glazyr', 'traces');
const pos = new Map();      // file -> { offset, line, rest }

function scan(initial) {
  let names = [];
  try { names = fs.readdirSync(DIR).filter(n => n.endsWith('.trace.jsonl')); } catch { return; }
  for (const n of names) {
    const p = path.join(DIR, n);
    let size;
    try { size = fs.statSync(p).size; } catch { continue; }
    if (!pos.has(n)) {
      if (initial) { pos.set(n, { offset: size, line: null, rest: '' }); continue; }
      pos.set(n, { offset: 0, line: 0, rest: '' });
      process.stdout.write(JSON.stringify({ file: n, newFile: true }) + '\n');
    }
    const st = pos.get(n);
    if (size <= st.offset) continue;
    const fd = fs.openSync(p, 'r');
    const buf = Buffer.alloc(size - st.offset);
    fs.readSync(fd, buf, 0, buf.length, st.offset);
    fs.closeSync(fd);
    st.offset = size;
    const parts = (st.rest + buf.toString('utf8')).split('\n');
    st.rest = parts.pop();
    for (const l of parts) {
      if (!l.trim()) continue;
      if (st.line !== null) st.line += 1;
      let record;
      try { record = JSON.parse(l); } catch { record = { unparsed: l }; }
      process.stdout.write(JSON.stringify({ file: n, line: st.line, record }) + '\n');
    }
  }
}

scan(true);
process.stdout.write(JSON.stringify({ ready: true, dir: DIR, existing: pos.size }) + '\n');
setInterval(() => scan(false), 50);
