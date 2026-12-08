#!/usr/bin/env node
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'share-stage-sync-'));
try {
	const archive = join(root, '..', 'mygo-music-stage-share', 'internal', 'stageweb', 'stage.zip');
	const desktop = join(root, '..', 'mygo-music-stage-share');
	// 同步目标由脚本位置决定，复制脚本才能隔离测试的输出。
	await mkdir(join(temp, 'scripts'));
	await mkdir(join(temp, 'src/lib'), { recursive: true });
	const script = join(temp, 'scripts/sync-stage.mjs');
	await copyFile(join(root, 'scripts/sync-stage.mjs'), script);
	const sync = () => spawnSync(process.execPath, [script, archive, desktop], { cwd: temp, encoding: 'utf8' });
	const result = sync();
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const report = JSON.parse(result.stdout);
	const hash = createHash('sha256').update(await readFile(archive)).digest('hex');
	assert.equal(report.directory, join(temp, 'static/stage', hash));
	const manifest = JSON.parse(await readFile(join(report.directory, 'manifest.json'), 'utf8'));
	assert.equal(manifest.sha256, hash);
	assert.ok(manifest.styles.includes(''));
	assert.ok(manifest.styles.includes('partita'));
	assert.ok(manifest.entrypoints.includes('mygo/index.html'));
	const entry = join(report.directory, 'mygo/index.html');
	const original = await readFile(entry);
	const repeated = sync();
	assert.equal(repeated.status, 0, repeated.stderr || repeated.stdout);
	assert.deepEqual(await readFile(entry), original);
	await rm(entry);
	const damaged = sync();
	assert.notEqual(damaged.status, 0);
	assert.equal(JSON.parse(await readFile(join(report.directory, 'manifest.json'), 'utf8')).sha256, hash);
} finally {
	await rm(temp, { recursive: true, force: true });
}
