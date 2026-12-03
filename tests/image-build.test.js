import fs from 'fs';
import { fillBuildScript, consoleText, buildStatus } from '../infra/build-script.js';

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