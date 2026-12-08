import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [archiveArg, desktopRootArg] = process.argv.slice(2);
if (!archiveArg || !desktopRootArg) throw new Error('Usage: node scripts/sync-stage.mjs <desktop-stage.zip> <desktop-repo-root>');
const archivePath = resolve(archiveArg);
const desktopRoot = resolve(desktopRootArg);
if (archivePath !== resolve(desktopRoot, 'internal/stageweb/stage.zip')) throw new Error('Archive must be the desktop repository internal/stageweb/stage.zip');
const archive = await readFile(archivePath);
const stylesSource = await readFile(join(desktopRoot, 'internal/app/ui_stage_styles.go'), 'utf8');
const stylesBlock = stylesSource.match(/var stageStyles = \[\]struct\{ id, label string \}\{([\s\S]*?)\n\}/)?.[1];
if (!stylesBlock) throw new Error('Could not read desktop stage style list');
const desktopStyles = [...stylesBlock.matchAll(/\{\s*"([^"]*)"\s*,/g)].map((match) => match[1] || 'classic');
if (new Set(desktopStyles).size !== desktopStyles.length || !desktopStyles.includes('classic')) throw new Error('Invalid desktop style IDs');
const styles = desktopStyles.map((id) => id === 'classic' ? '' : id);
const hash = createHash('sha256').update(archive).digest('hex');
// 放进 _app/immutable 才会被 adapter-node 标成一年 immutable；目录名本身就是内容哈希。
const root = join(repo, 'static', '_app', 'immutable', 'stage', hash);
const parent = dirname(root);
const manifestPath = join(root, 'manifest.json');
const sharedStylesPath = join(repo, 'src/lib/shared-stage-styles.ts');

const eocdSignature = 0x06054b50;
let eocd = -1;
for (let offset = archive.length - 22; offset >= Math.max(0, archive.length - 65557); offset--) {
	if (archive.readUInt32LE(offset) === eocdSignature) { eocd = offset; break; }
}
if (eocd < 0) throw new Error('ZIP end-of-central-directory record missing');
const entryCount = archive.readUInt16LE(eocd + 10);
const centralOffset = archive.readUInt32LE(eocd + 16);
const entries = [];
let cursor = centralOffset;
for (let index = 0; index < entryCount; index++) {
	if (archive.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Invalid ZIP central directory');
	const method = archive.readUInt16LE(cursor + 10);
	const compressedSize = archive.readUInt32LE(cursor + 20);
	const nameLength = archive.readUInt16LE(cursor + 28);
	const extraLength = archive.readUInt16LE(cursor + 30);
	const commentLength = archive.readUInt16LE(cursor + 32);
	const localOffset = archive.readUInt32LE(cursor + 42);
	const name = archive.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
	cursor += 46 + nameLength + extraLength + commentLength;
	if (name.endsWith('/')) continue;
	if (name.startsWith('/') || name.split('/').some((part) => part === '..' || part === '.')) throw new Error(`Unsafe ZIP path: ${name}`);
	if (method !== 0 && method !== 8) throw new Error(`Unsupported ZIP compression method ${method}: ${name}`);
	if (archive.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`Invalid ZIP local header: ${name}`);
	const dataOffset = localOffset + 30 + archive.readUInt16LE(localOffset + 26) + archive.readUInt16LE(localOffset + 28);
	const compressed = archive.subarray(dataOffset, dataOffset + compressedSize);
	entries.push([name, method === 8 ? inflateRawSync(compressed) : Buffer.from(compressed)]);
}
if (!entries.some(([name]) => name === 'mygo/index.html')) throw new Error('Stage entry point missing from archive');
const manifest = {
	sha256: hash,
	archiveBytes: archive.length,
	unpackedBytes: entries.reduce((sum, [, bytes]) => sum + bytes.length, 0),
	styles,
	entrypoints: ['mygo/index.html']
};

const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
const existingManifest = await readFile(manifestPath, 'utf8').catch((error) => {
	if (error.code !== 'ENOENT') throw error;
});
// 同哈希目录可能正在被访问。重复同步只校验，不删除或替换已有资源。
if (existingManifest !== undefined) {
	if (existingManifest !== manifestText) throw new Error(`Stage manifest mismatch: ${root}`);
	for (const [name, content] of entries) {
		if (!(await readFile(stagePath(root, name))).equals(content)) throw new Error(`Stage asset mismatch: ${name}`);
	}
} else {
	await mkdir(parent, { recursive: true });
	// 内容哈希是新目录名。独占创建，写完清单后才切换页面入口。
	await mkdir(root);
	try {
		for (const [name, content] of entries) {
			const target = stagePath(root, name);
			await mkdir(dirname(target), { recursive: true });
			await writeFile(target, content, { flag: 'wx' });
		}
		await writeFile(manifestPath, manifestText, { flag: 'wx' });
	} catch (error) {
		await rm(root, { recursive: true, force: true });
		throw error;
	}
}
await writeFile(sharedStylesPath, `export const SHARED_STAGE_STYLES = ${JSON.stringify(styles)} as const;\nexport const SHARED_STAGE_URL = '/_app/immutable/stage/${hash}/mygo/index.html';\n`);

function stagePath(directory, name) {
	const target = resolve(directory, name);
	if (!target.startsWith(directory + sep)) throw new Error(`Unsafe ZIP path: ${name}`);
	return target;
}
console.log(JSON.stringify({ directory: root, ...manifest }, null, 2));
