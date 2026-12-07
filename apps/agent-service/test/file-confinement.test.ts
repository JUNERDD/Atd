import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { SearchBackend } from '../dist/file-search/backend.js';
import { AttachRefused, FileSearchService } from '../dist/file-search/service.js';
import { confined, confinedWrite } from '../dist/service-fs.js';
import { checkChildPath } from '../dist/subagents/intersection.js';

/**
 * The agent's file tools (and a subagent's) never write the service's security state, the plugin
 * store or the automations, whatever the task's working directory: approvals, installed plugin
 * code and saved automations change only through the service's own routes and confirmed tools.
 */

const temporary: string[] = [];
after(async () => {
  for (const dir of temporary) await rm(dir, { recursive: true, force: true });
});

test('file tools never write the approval store, the plugin store or the automations', async () => {
  // tmpdir is a symlink on macOS (/var → /private/var), so both spellings are exercised.
  const dataDir = await mkdtemp(path.join(tmpdir(), 'launch-confine-'));
  temporary.push(dataDir);
  const realData = await realpath(dataDir);
  await mkdir(path.join(dataDir, 'security'), { recursive: true });
  await mkdir(path.join(dataDir, 'plugins'), { recursive: true });
  await mkdir(path.join(dataDir, 'automations', 'folders'), { recursive: true });
  const link = path.join(await mkdtemp(path.join(tmpdir(), 'launch-link-')), 'data');
  temporary.push(path.dirname(link));
  await symlink(realData, link, 'junction');
  const blocked = [
    path.join(dataDir, 'security', 'launch-approvals.json'),
    path.join(realData, 'security', 'new', 'file.json'),
    path.join(link, 'plugins', 'state.json'),
    path.join(dataDir, 'plugins', 'revisions', 'kit', 'server.js'),
    path.join(dataDir, 'automations', 'automations.json'),
    path.join(link, 'automations', 'folders', 'snapshot.json'),
    ...(process.platform === 'darwin' ? [path.join(dataDir, 'SECURITY', 'x.json')] : []),
  ];
  // The worst case: a task whose working directory is the data dir itself.
  for (const cwd of [dataDir, path.join(dataDir, 'tasks', 't1')]) {
    const relative = path.relative(cwd, path.join(dataDir, 'security', 'launch-approvals.json'));
    for (const target of [...blocked, relative]) {
      await assert.rejects(confinedWrite(cwd, dataDir, target), /blocked/, `${cwd} → ${target}`);
      await assert.rejects(
        checkChildPath({ cwd, dataDir, rawPath: target, write: true }),
        /blocked/,
        `child ${target}`,
      );
    }
  }
  const allowed = await confinedWrite(dataDir, dataDir, 'tasks/t1/notes.md');
  assert.equal(allowed.location, 'inside');
  const readable = await confined(dataDir, dataDir, 'security/launch-approvals.json');
  assert.equal(readable.location, 'inside', 'reading is not a write');
});

test('Windows file search offers external OneDrive and rechecks links before attaching', async (t) => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'atd-onedrive-scope-')));
  temporary.push(dir);
  const home = path.join(dir, 'home');
  const cloud = path.join(dir, 'cloud');
  const dataDir = path.join(cloud, 'service');
  const documents = path.join(cloud, 'documents');
  const outside = path.join(dir, 'outside');
  await Promise.all(
    [home, dataDir, documents, outside].map((folder) => mkdir(folder, { recursive: true })),
  );
  const oldOneDrive = process.env.OneDrive;
  const oldCommercial = process.env.OneDriveCommercial;
  process.env.OneDrive = documents;
  process.env.OneDriveCommercial = cloud;
  t.after(() => {
    if (oldOneDrive === undefined) delete process.env.OneDrive;
    else process.env.OneDrive = oldOneDrive;
    if (oldCommercial === undefined) delete process.env.OneDriveCommercial;
    else process.env.OneDriveCommercial = oldCommercial;
  });
  const notes = path.join(documents, 'notes.md');
  const blocked = [path.join(dataDir, 'token.md'), path.join(outside, 'notes.md')];
  await Promise.all([notes, ...blocked].map((file) => writeFile(file, '# Notes\n')));
  const backend: SearchBackend = {
    async search() {
      return {
        state: 'ok',
        hits: [notes, ...blocked].map((file, index) => ({
          id: String(index),
          path: file,
          name: path.basename(file),
          size: null,
          modifiedAt: null,
          matches: [],
        })),
      };
    },
    warm: async () => undefined,
    close: async () => undefined,
  };
  const readNames: string[] = [];
  const service = new FileSearchService(
    () => backend,
    {
      async saveAll(files) {
        for await (const file of files) {
          const bytes = 'read' in file ? await file.read() : file.bytes;
          assert.equal(Buffer.from(bytes).toString('utf8'), '# Notes\n');
          readNames.push(file.name);
        }
        return [];
      },
    },
    { home, dataDir, platform: 'win32' },
  );
  t.after(() => service.close());
  const reply = await service.search('panel', { query: 'notes', limit: 5 });
  assert.deepEqual(
    reply.results.map(({ name, location }) => [name, location]),
    [['notes.md', 'OneDrive Commercial/documents']],
  );
  const resultId = reply.results[0]!.resultId;
  await service.attach('panel', [resultId]);
  assert.deepEqual(readNames, ['notes.md']);

  await rm(documents, { recursive: true });
  await symlink(outside, documents, 'junction');
  await assert.rejects(service.attach('panel', [resultId]), AttachRefused);
  assert.deepEqual(readNames, ['notes.md']);
});
