// Tests for coach data kept in Google Drive (students, photos, certificate
// design, moving old database data, backups). Uses an in-memory Drive.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');
const { webcrypto } = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '../supabase/functions/google-drive-oauth/index.ts'), 'utf8');
const centreId = '11111111-1111-4111-8111-111111111111';
const coachId = '33333333-3333-4333-8333-333333333333';
const SUPABASE_URL = 'https://fixture.supabase.test';
const publicUrl = p => `${SUPABASE_URL}/storage/v1/object/public/profile-images/${p}`;

function memoryDrive() {
  const files = new Map();
  let next = 1;
  const stamp = () => new Date(Date.now() + next).toISOString();
  function matches(file, q) {
    const parent = /'([^']+)' in parents/.exec(q)?.[1];
    if (parent && !file.parents.includes(parent)) return false;
    const name = /name = '([^']+)'/.exec(q)?.[1];
    if (name && file.name !== name) return false;
    const mime = /mimeType = '([^']+)'/.exec(q)?.[1];
    if (mime && file.mimeType !== mime) return false;
    for (const [, key, value] of q.matchAll(/appProperties has \{ key='([^']+)' and value='([^']+)' \}/g)) {
      if (file.appProperties?.[key] !== value) return false;
    }
    return !file.trashed;
  }
  function parseMultipart(body) {
    const text = Buffer.from(body).toString('latin1');
    const parts = text.split(/--dsm-[^\r\n]+/).filter(part => part.includes('Content-Type'));
    const meta = JSON.parse(parts[0].split('\r\n\r\n')[1].trim());
    const content = parts[1].split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, '');
    return { meta, content: Buffer.from(content, 'latin1') };
  }
  async function fetch(url, options = {}) {
    url = new URL(String(url));
    const method = options.method || 'GET';
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'access', expires_in: 3600 });
    const id = decodeURIComponent(url.pathname.split('/files/')[1] || '');
    if (url.pathname.startsWith('/upload/drive/v3/files')) {
      const { meta, content } = parseMultipart(options.body);
      if (method === 'PATCH') {
        const file = files.get(id);
        Object.assign(file, meta, { content, modifiedTime: stamp() });
        next += 1;
        return Response.json({ id });
      }
      const newId = `file${String(next++).padStart(8, '0')}`;
      files.set(newId, { id: newId, ...meta, parents: meta.parents || [], content, createdTime: stamp(), modifiedTime: stamp() });
      return Response.json({ id: newId });
    }
    if (method === 'POST') {
      const meta = JSON.parse(options.body);
      const newId = `folder${String(next++).padStart(8, '0')}`;
      files.set(newId, { id: newId, ...meta, parents: meta.parents || [], createdTime: stamp() });
      return Response.json({ id: newId });
    }
    if (method === 'DELETE') { files.delete(id); return new Response(null, { status: 204 }); }
    if (id && url.searchParams.get('alt') === 'media') {
      const file = files.get(id);
      return file ? new Response(file.content, { headers: { 'content-type': file.mimeType } }) : new Response('', { status: 404 });
    }
    if (id) return files.has(id) ? Response.json({ id }) : new Response('', { status: 404 });
    const q = url.searchParams.get('q') || '';
    const list = [...files.values()].filter(file => matches(file, q))
      .map(({ content, ...meta }) => meta);
    return Response.json({ files: list });
  }
  return { files, fetch, byKind: kind => [...files.values()].filter(f => f.appProperties?.dsmKind === kind) };
}

function fixture({ connected = true } = {}) {
  const drive = memoryDrive();
  const tables = {
    centre_memberships: [{ centre_id: centreId, user_id: coachId, role: 'coach' }],
    coaches: [{ id: coachId, name: 'Coach', report_layout: {} }],
    coach_drive_connections: [],
    students: [], audit_logs: [],
  };
  const storage = new Map();
  const env = {
    SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: 'key', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret',
    GOOGLE_REDIRECT_URI: 'https://app.test/cb', DRIVE_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 4).toString('base64'),
  };
  function query(table) {
    let op = 'read', values, head = false, countWanted = false, selection = '*', max = Infinity;
    const filters = [];
    const q = {
      select(fields = '*', opts = {}) { selection = fields; head = !!opts.head; countWanted = !!opts.count; return q; },
      eq(field, value) { filters.push(row => row[field] === value); return q; },
      in(field, list) { filters.push(row => list.includes(row[field])); return q; },
      gt() { return q; }, order() { return q; }, limit(n) { max = n; return q; },
      delete() { op = 'delete'; return q; }, insert(v) { op = 'insert'; values = v; return q; },
      update(v) { op = 'update'; values = v; return q; }, upsert(v) { op = 'upsert'; values = v; return q; },
      maybeSingle: async () => run(true), single: async () => run(true),
      then(resolve, reject) { return Promise.resolve(run(false)).then(resolve, reject); },
    };
    function run(single) {
      const all = tables[table] ||= [];
      let rows = all.filter(row => filters.every(f => f(row))).slice(0, max);
      if (op === 'delete') tables[table] = all.filter(row => !rows.includes(row));
      if (op === 'insert') { all.push(structuredClone(values)); rows = [values]; }
      if (op === 'update') rows.forEach(row => Object.assign(row, values));
      if (head) return { data: null, count: rows.length, error: null };
      rows = rows.map(row => selection === '*' ? structuredClone(row)
        : Object.fromEntries(selection.split(',').map(f => f.trim()).filter(f => f in row).map(f => [f, row[f]])));
      return { data: single ? rows[0] || null : rows, count: countWanted ? rows.length : null, error: null };
    }
    return q;
  }
  const admin = {
    from: query,
    auth: { getUser: async () => ({ data: { user: { id: coachId, email: 'coach@test', app_metadata: {} } }, error: null }) },
    storage: { from: () => ({
      getPublicUrl: p => ({ data: { publicUrl: publicUrl(p) } }),
      list: async (folder, { search }) => ({ data: [...storage.keys()].filter(k => k.startsWith(`${folder}/${search}`)).map(k => ({ name: k.slice(folder.length + 1) })), error: null }),
      download: async p => storage.has(p) ? { data: new Blob([storage.get(p)], { type: 'image/png' }), error: null } : { data: null, error: { message: 'missing' } },
      remove: async paths => { paths.forEach(p => storage.delete(p)); return { data: [], error: null }; },
    }) },
  };
  const sandbox = {
    console, Request, Response, URL, URLSearchParams, TextEncoder, TextDecoder, Uint8Array, Date, Map, Set, Blob, Buffer,
    atob, btoa, crypto: webcrypto, createClient: () => admin,
    Deno: { env: { get: key => env[key] }, serve: handler => { sandbox.handler = handler; } },
    fetch: drive.fetch,
  };
  const context = vm.createContext(sandbox);
  const code = stripTypeScriptTypes(source.replace(/^import .*;\n/gm, '').replace(/^export /gm, ''), { mode: 'strip' });
  vm.runInContext(code + '\nglobalThis.sealToken = async (text, key) => { const k = await crypto.subtle.importKey("raw", Uint8Array.from(atob(key), c => c.charCodeAt(0)), "AES-GCM", false, ["encrypt"]); const iv = crypto.getRandomValues(new Uint8Array(12)); const out = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, new TextEncoder().encode(text))); return btoa(String.fromCharCode(...iv)) + "." + btoa(String.fromCharCode(...out)); };', context);
  const ready = (async () => {
    if (!connected) return;
    drive.files.set('root-folder', { id: 'root-folder', name: 'Root', mimeType: 'application/vnd.google-apps.folder', parents: [] });
    tables.coach_drive_connections.push({ coach_id: coachId, centre_id: centreId, root_folder_id: 'root-folder', root_folder_url: 'https://drive.test/root', status: 'connected', encrypted_refresh_token: await context.sealToken('refresh', env.DRIVE_TOKEN_ENCRYPTION_KEY) });
  })();
  return {
    drive, tables, storage,
    async request(body) {
      await ready;
      const response = await sandbox.handler(new Request(`${SUPABASE_URL}/functions/v1/google-drive-oauth`, {
        method: 'POST', headers: { authorization: 'Bearer session', 'content-type': 'application/json' }, body: JSON.stringify({ centre_id: centreId, ...body }),
      }));
      return { status: response.status, body: await response.json() };
    },
  };
}

const pngDataUrl = 'data:image/png;base64,' + Buffer.from('fake-png-bytes').toString('base64');

test('without Drive, student data actions ask the coach to connect Drive', async () => {
  const f = fixture({ connected: false });
  const result = await f.request({ action: 'data-load' });
  assert.equal(result.status, 409);
  assert.equal(result.body.code, 'DRIVE_NOT_CONNECTED');
});

test('students and photos are saved in Drive and come back with a signed photo link', async () => {
  const f = fixture();
  const upload = await f.request({ action: 'image-upload', kind: 'student', name: 'ali', data_url: pngDataUrl });
  assert.equal(upload.status, 200, JSON.stringify(upload.body));
  assert.match(upload.body.url, /\/functions\/v1\/drive-media\?c=.+&f=.+&s=.+/);
  const saved = await f.request({ action: 'student-save', student: { id: 'stu-1', name: 'Ali', age: '9', parentHp: '012', lessons: 3, photo: upload.body.url } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.student.photo, upload.body.url);
  assert.equal(f.tables.students.length, 0, 'nothing is written to the database');
  // Saving again updates the same file.
  await f.request({ action: 'student-save', student: { id: 'stu-1', name: 'Ali Bin Abu', photo: upload.body.url } });
  assert.equal(f.drive.byKind('student').length, 1);
  const loaded = await f.request({ action: 'data-load' });
  assert.equal(loaded.status, 200, JSON.stringify(loaded.body));
  assert.deepEqual(loaded.body.students.map(s => [s.id, s.name, s.photo]), [['stu-1', 'Ali Bin Abu', upload.body.url]]);
  assert.equal(loaded.body.migration_pending, false);
});

test('a forged photo link is not accepted as a Drive photo', async () => {
  const f = fixture();
  const forged = `${SUPABASE_URL}/functions/v1/drive-media?c=${coachId}&f=someoneElsesFile1&s=wrongsignature`;
  const saved = await f.request({ action: 'student-save', student: { id: 'stu-2', name: 'Ben', photo: forged } });
  assert.equal(saved.status, 200);
  assert.equal(JSON.parse(f.drive.byKind('student')[0].description).photoFile, '');
});

test('the certificate design is saved in Drive and cleared from the database', async () => {
  const f = fixture();
  f.tables.coaches[0].report_layout = { templateId: 'classic' };
  const saved = await f.request({ action: 'design-save', layout: { templateId: 'heritage', layers: [] } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(Object.keys(f.tables.coaches[0].report_layout).length, 0);
  const loaded = await f.request({ action: 'data-load' });
  assert.equal(loaded.body.design.templateId, 'heritage');
});

test('old database students, photos and design images move to Drive and are removed from the database', async () => {
  const f = fixture();
  for (let i = 0; i < 12; i += 1) {
    f.tables.students.push({ id: `old-${i}`, coach_id: coachId, name: `Kid ${i}`, parent_hp: '011', age: '8', lessons: i, status: 'Active', photo: i === 0 ? publicUrl('student/old-0-1.jpg') : '', created_at: '2026-01-01' });
  }
  f.storage.set('student/old-0-1.jpg', 'photo-bytes');
  f.storage.set(`certificate/${coachId}-9.png`, 'logo-bytes');
  f.tables.coaches[0].report_layout = { templateId: 'classic', layers: [{ id: 'logo', source: publicUrl(`certificate/${coachId}-9.png`) }] };
  // A saved report that still points at the old image.
  f.drive.files.set('reports', { id: 'reports', name: 'Reports', mimeType: 'application/vnd.google-apps.folder', parents: ['root-folder'] });
  f.drive.files.set('records', { id: 'records', name: 'Records', mimeType: 'application/vnd.google-apps.folder', parents: ['reports'] });
  f.drive.files.set('rep1', { id: 'rep1', name: 'report-1.json', mimeType: 'application/json', parents: ['records'], appProperties: {}, content: Buffer.from(JSON.stringify({ certificateDesign: { layers: [{ source: publicUrl(`certificate/${coachId}-9.png`) }] } })) });

  const pending = await f.request({ action: 'data-load' });
  assert.equal(pending.body.migration_pending, true);
  let rounds = 0, result;
  do { result = await f.request({ action: 'data-migrate' }); rounds += 1; assert.equal(result.status, 200, JSON.stringify(result.body)); } while (!result.body.done && rounds < 10);
  assert.equal(result.body.done, true);
  assert.equal(f.tables.students.length, 0);
  assert.equal(f.storage.size, 0, 'old images are deleted');
  assert.equal(Object.keys(f.tables.coaches[0].report_layout).length, 0);
  const loaded = await f.request({ action: 'data-load' });
  assert.equal(loaded.body.students.length, 12);
  assert.equal(loaded.body.migration_pending, false);
  const kid0 = loaded.body.students.find(s => s.id === 'old-0');
  assert.match(kid0.photo, /drive-media/);
  assert.match(loaded.body.design.layers[0].source, /drive-media/);
  const report = f.drive.files.get('rep1').content.toString();
  assert.doesNotMatch(report, /storage\/v1\/object/);
  assert.match(report, /drive-media/);
  // Running it again changes nothing.
  const again = await f.request({ action: 'data-migrate' });
  assert.equal(again.body.done, true);
  assert.equal(f.drive.byKind('student').length, 12);
});

test('a backup is made once a day, can be forced, and only the newest 30 are kept', async () => {
  const f = fixture();
  await f.request({ action: 'student-save', student: { id: 'stu-1', name: 'Ali' } });
  const first = await f.request({ action: 'backup-run' });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.ok(first.body.last_backup_at);
  const second = await f.request({ action: 'backup-run' });
  assert.equal(second.body.skipped, true);
  const backup = JSON.parse(f.drive.byKind('backup')[0].content.toString());
  assert.equal(backup.students[0].name, 'Ali');
  for (let i = 0; i < 31; i += 1) await f.request({ action: 'backup-run', force: true });
  assert.equal(f.drive.byKind('backup').length, 30);
});

test('reports for a student kept in Drive can be saved and listed; unknown students are refused', async () => {
  const f = fixture();
  await f.request({ action: 'student-save', student: { id: 'stu-1', name: 'Ali' } });
  const record = { schemaVersion: 1, recordType: 'draft', id: 'draft-abc', coachId, studentId: 'stu-1', summary: {} };
  const saved = await f.request({ action: 'report-save', record });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const refused = await f.request({ action: 'report-save', record: { ...record, id: 'draft-xyz', studentId: 'nobody' } });
  assert.equal(refused.status, 403);
  const list = await f.request({ action: 'report-list' });
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.deepEqual(list.body.records.map(r => r.id), ['draft-abc']);
  assert.equal(list.body.warnings.length, 0);
});

test("the coach's phone and photo move to Drive; the database keeps only a link to the photo", async () => {
  const f = fixture();
  f.tables.coaches[0].phone = '012-3456789';
  f.tables.coaches[0].photo = publicUrl(`coach/${coachId}-5.jpg`);
  f.storage.set(`coach/${coachId}-5.jpg`, 'face');
  assert.equal((await f.request({ action: 'data-load' })).body.migration_pending, true);
  let result;
  do { result = await f.request({ action: 'data-migrate' }); } while (!result.body.done);
  assert.equal(f.tables.coaches[0].phone, '');
  assert.match(f.tables.coaches[0].photo, /drive-media/);
  assert.equal(f.storage.size, 0);
  const loaded = await f.request({ action: 'data-load' });
  assert.equal(loaded.body.profile.phone, '012-3456789');
  assert.equal(loaded.body.migration_pending, false);
  const saved = await f.request({ action: 'profile-save', profile: { phone: '019-1111111' } });
  assert.equal(saved.body.profile.phone, '019-1111111');
  assert.equal((await f.request({ action: 'data-load' })).body.profile.phone, '019-1111111');
});
