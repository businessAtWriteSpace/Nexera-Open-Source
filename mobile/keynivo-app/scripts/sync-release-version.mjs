import { readFileSync, writeFileSync } from 'node:fs';
import { config as loadEnv } from 'dotenv';

const project = new URL('../', import.meta.url);
const files = ['release-version.json', 'package.json', 'package-lock.json'];
const sampleEnvFile = new URL('.env.example', project);
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parts(version) {
  const numbers = versionPattern.test(version) ? version.split('.').map(Number) : [];
  if (numbers.length !== 3 || !numbers.every(Number.isSafeInteger)) {
    throw new Error('MOBILE_APP_VERSION must use numeric major.minor.patch format.');
  }
  return numbers;
}

function compareVersions(left, right) {
  const rightParts = parts(right);
  return parts(left).map((part, index) => Math.sign(part - rightParts[index])).find(Boolean) ?? 0;
}

if (process.env.EXPO_NO_DOTENV !== '1') loadEnv({ path: new URL('.env', project) });
const version = process.env.MOBILE_APP_VERSION?.trim() ?? '';
const [release, metadata, lock] = files.map((file) => JSON.parse(readFileSync(new URL(file, project), 'utf8')));
const sampleEnv = readFileSync(sampleEnvFile, 'utf8');
const sampleVersionLine = /^MOBILE_APP_VERSION=[^\r\n]*$/m;
if (!sampleVersionLine.test(sampleEnv)) throw new Error('The sample environment is missing MOBILE_APP_VERSION.');
const change = compareVersions(version, release.version);
if (change < 0) throw new Error('MOBILE_APP_VERSION must be the current release or a newer version.');

const build = release.build + (change === 1 ? 1 : 0);
if (!Number.isInteger(build) || build < 1 || build > 2_100_000_000 || !lock.packages?.['']) {
  throw new Error('The release snapshot or npm lockfile is invalid.');
}

release.version = version;
release.build = build;
metadata.version = version;
lock.version = version;
lock.packages[''].version = version;

for (const [index, value] of [release, metadata, lock].entries()) {
  const file = new URL(files[index], project);
  const contents = `${JSON.stringify(value, null, 2)}\n`;
  if (readFileSync(file, 'utf8') !== contents) writeFileSync(file, contents);
}

const nextSampleEnv = sampleEnv.replace(sampleVersionLine, `MOBILE_APP_VERSION=${version}`);
if (sampleEnv !== nextSampleEnv) writeFileSync(sampleEnvFile, nextSampleEnv);

process.stdout.write(`Keynivo ${version} · build ${build}\n`);
