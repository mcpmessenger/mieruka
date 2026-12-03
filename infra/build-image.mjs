/**
 * build-image.mjs — build the runner box image (AMI) from the committed HEAD.
 *
 *   node infra/build-image.mjs            (needs the mieruka-foundation stack and the AWS CLI)
 *
 *   1. git archive HEAD -> s3://<run bucket>/artifacts/images/<commit>.tar, presigned for one hour
 *   2. launch a builder instance (Ubuntu 24.04, tagged Project=mieruka) with infra/box/build.sh as user-data
 *   3. follow the serial console until MIERUKA-BUILD-OK or MIERUKA-BUILD-FAILED (40 min limit)
 *   4. OK: image the stopped builder, wait until available, terminate the builder, write infra/images/<ami>.json
 *      FAILED or timeout: save the console output, terminate the builder, exit 1 (no image)
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGION = 'us-east-1';
const aws = (...a) => execFileSync('aws', [...a, '--region', REGION, '--output', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
const awsJson = (...a) => JSON.parse(aws(...a) || 'null');
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);
const TAGS = kind => `ResourceType=${kind},Tags=[{Key=Project,Value=mieruka},{Key=Role,Value=image-builder},{Key=Name,Value=mieruka-image-builder}]`;

// tracked changes only: the image is built from the archive of HEAD, which never contains untracked files
const dirty = git('status', '--porcelain', '--untracked-files=no', '--', 'harness', 'app', 'infra', 'package.json', 'package-lock.json');
if (dirty) throw new Error(`commit first: the image bakes HEAD, and these paths have changes:\n${dirty}`);
const commit = git('rev-parse', 'HEAD');
const out = Object.fromEntries(awsJson('cloudformation', 'describe-stacks', '--stack-name', 'mieruka-foundation').Stacks[0].Outputs.map(o => [o.OutputKey, o.OutputValue]));

// 1. source archive
const tar = path.join(process.env.TEMP ?? '/tmp', `mieruka-${commit.slice(0, 12)}.tar`);
execFileSync('git', ['archive', '--format=tar', '-o', tar, commit], { cwd: ROOT });
const key = `artifacts/images/${commit}.tar`;
aws('s3', 'cp', tar, `s3://${out.RunBucketName}/${key}`, '--only-show-errors');
const url = execFileSync('aws', ['s3', 'presign', `s3://${out.RunBucketName}/${key}`, '--expires-in', '3600', '--region', REGION], { encoding: 'utf8' }).trim();
log('source', commit, `-> s3://${out.RunBucketName}/${key}`);

// 2. builder
const userData = fs.readFileSync(path.join(ROOT, 'infra', 'box', 'build.sh'), 'utf8').replace('__ARCHIVE_URL__', url).replace('__GIT_COMMIT__', commit);
const udFile = path.join(process.env.TEMP ?? '/tmp', 'mieruka-build-userdata.sh');
fs.writeFileSync(udFile, userData);
const baseAmi = awsJson('ssm', 'get-parameter', '--name', '/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id').Parameter.Value;
const run = awsJson('ec2', 'run-instances', '--image-id', baseAmi, '--instance-type', 't3.large', '--count', '1',
  '--subnet-id', out.PublicSubnetId, '--security-group-ids', out.RunnerSecurityGroupId,
  '--instance-initiated-shutdown-behavior', 'stop',
  '--metadata-options', 'HttpTokens=required,HttpPutResponseHopLimit=1,HttpEndpoint=enabled',
  '--block-device-mappings', 'DeviceName=/dev/sda1,Ebs={VolumeSize=16,VolumeType=gp3,Encrypted=true,DeleteOnTermination=true}',
  '--tag-specifications', TAGS('instance'), TAGS('volume'),
  '--user-data', `file://${udFile}`);
fs.unlinkSync(udFile);
const builder = run.Instances[0].InstanceId;
log('builder', builder, 'from', baseAmi);

const terminate = () => { try { aws('ec2', 'terminate-instances', '--instance-ids', builder); log('builder terminated'); } catch (e) { log('TERMINATE FAILED', e.message); } };
const saveConsole = (name, text) => { const f = path.join(ROOT, 'infra', 'images', name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };

// 3. follow the console
let console_ = '', seenSteps = new Set(), result = null;
const deadline = Date.now() + 40 * 60_000;
while (Date.now() < deadline) {
  await sleep(30_000);
  try { console_ = Buffer.from(awsJson('ec2', 'get-console-output', '--instance-id', builder, '--latest').Output ?? '', 'base64').toString('utf8') || console_; } catch { /* not yet */ }
  if (!console_) { try { console_ = awsJson('ec2', 'get-console-output', '--instance-id', builder, '--latest').Output ?? ''; } catch { /* not yet */ } }
  for (const m of console_.matchAll(/MIERUKA-BUILD-STEP ([^\r\n]+)/g)) if (!seenSteps.has(m[1])) { seenSteps.add(m[1]); log('step:', m[1]); }
  if (/MIERUKA-BUILD-FAILED/.test(console_)) { result = 'failed'; break; }
  if (/MIERUKA-BUILD-OK/.test(console_)) { result = 'ok'; break; }
}
if (result !== 'ok') {
  const f = saveConsole(`build-${commit.slice(0, 12)}-${result ?? 'timeout'}.console.txt`, console_);
  log('BUILD', result ?? 'TIMED OUT', '- console saved to', f);
  log((console_.match(/MIERUKA-BUILD-FAILED[^\r\n]*/) || ['(no failure line)'])[0]);
  terminate();
  process.exit(1);
}
const manifest = JSON.parse(Buffer.from(console_.match(/MIERUKA-BUILD-MANIFEST ([A-Za-z0-9+/=]+)/)[1], 'base64').toString('utf8'));
log('build ok; waiting for the builder to stop');
aws('ec2', 'wait', 'instance-stopped', '--instance-ids', builder);

// 4. image
const name = `mieruka-runner-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${commit.slice(0, 7)}-${Date.now().toString(36)}`;
const tagImage = kind => `ResourceType=${kind},Tags=[{Key=Project,Value=mieruka},{Key=Role,Value=runner-image},{Key=Name,Value=${name}},{Key=GitCommit,Value=${commit}}]`;
const ami = awsJson('ec2', 'create-image', '--instance-id', builder, '--name', name, '--description', `Mieruka runner box, harness ${commit.slice(0, 12)}, Glazyr ${manifest.versions.glazyr.version}, Playwright MCP ${manifest.versions.playwrightMcp.version}`,
  '--tag-specifications', tagImage('image'), tagImage('snapshot')).ImageId;
log('image', ami, name);
aws('ec2', 'wait', 'image-available', '--image-ids', ami);
log('image available');
terminate();
const rec = { imageId: ami, name, region: REGION, gitCommit: commit, builder, baseAmi, builtAt: manifest.builtAt, manifest };
const f = path.join(ROOT, 'infra', 'images', `${ami}.json`);
fs.mkdirSync(path.dirname(f), { recursive: true });
fs.writeFileSync(f, JSON.stringify(rec, null, 2) + '\n');
log('wrote', path.relative(ROOT, f));
console.log(JSON.stringify(rec.manifest.versions, null, 2));
