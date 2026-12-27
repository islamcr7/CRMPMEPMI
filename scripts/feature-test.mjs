// Tests de sécurité, de facturation et d'automatisation de l'API (complète smoke-test.sh).
// Sur une base de TEST seedée : le script crée des comptes et des documents.
// Usage : node scripts/feature-test.mjs http://localhost:4000/api
import { createHmac } from 'node:crypto';
import fs from 'node:fs';

const B = process.argv[2] ?? 'http://localhost:4000/api';
const env = Object.fromEntries(fs.readFileSync(new URL('../server/.env', import.meta.url), 'utf8').split(/\r?\n/).map((l) => l.match(/^(\w+)="?([^"]*)"?$/)).filter(Boolean).map((m) => [m[1], m[2]]));
const run = Date.now().toString(36);
let failed = 0;
let passed = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? passed++ : failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (attendu : ${JSON.stringify(want)}, obtenu : ${JSON.stringify(got)})`}`);
};

class Session {
  cookie = '';
  async req(method, path, body, headers = {}) {
    const res = await fetch(B + path, { method, headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set?.startsWith('crm_token=')) this.cookie = set.split(';')[0];
    const text = await res.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* CSV, PDF, ics */ }
    return { status: res.status, data, headers: res.headers };
  }
  get = (p) => this.req('GET', p);
  post = (p, b = {}) => this.req('POST', p, b);
  patch = (p, b) => this.req('PATCH', p, b);
  del = (p) => this.req('DELETE', p);
  login = (email, password) => this.post('/auth/login', { email, password });
}
const times = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
const statuses = (rs) => { const o = {}; for (const r of rs) o[r.status] = (o[r.status] ?? 0) + 1; return o; };
const day = (n) => { const d = new Date(Date.now() + n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function totp(secret, shift = 0) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret].map((c) => A.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + shift));
  const h = createHmac('sha1', key).update(m).digest(); const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}

const a = new Session();
const s = new Session();
await a.login(env.SEED_ADMIN_EMAIL ?? 'admin@crm.local', env.SEED_ADMIN_PASSWORD);
await s.login('commercial@crm.local', env.SEED_SALES_PASSWORD);
const PW = `Mdp-${run}-1`;
const mk = async (name, roleId) => (await a.post('/users', { email: `${name}-${run}@test.local`, name, roleId, password: PW })).data;
const line = (unitPrice, taxRate = 20, quantity = 1) => ({ description: 'Ligne', quantity, unitPrice, taxRate });
const company = (await a.post('/companies', { name: `Secret ${run}`, taxId: 'FR-SECRET', email: 'client@example.test', notes: 'CONFIDENTIEL' })).data;
const contact = (await a.post('/contacts', { firstName: 'Zoé', lastName: `Privée ${run}`, email: `zoe-${run}@example.test`, companyId: company.id })).data;
const deal = (await a.post('/deals', { title: `Affaire ${run}`, amount: 1000, companyId: company.id })).data;
const mine = (await s.post('/companies', { name: `Mienne ${run}` })).data;
const quote = async (lines = [line(1000)], extra = {}) => (await a.post('/documents', { type: 'QUOTE', companyId: company.id, lines, ...extra })).data;
const sent = async (...args) => { const q = await quote(...args); await a.patch(`/documents/${q.id}`, { status: 'SENT' }); return q; };
const invoice = async (extra = {}, lines = [line(100)]) => (await a.post('/documents', { type: 'INVOICE', companyId: company.id, lines, ...extra })).data;
const issued = async (...args) => { const d = await invoice(...args); return (await a.patch(`/documents/${d.id}`, { status: 'SENT' })).data; };

console.log('Portée : fiches d’un collègue citées dans une demande');
check('devis au nom de son client -> 404', (await s.post('/documents', { type: 'QUOTE', companyId: company.id, lines: [line(1)] })).status, 404);
check('contact rattaché à son entreprise -> 404', (await s.post('/contacts', { firstName: 'X', lastName: 'Y', companyId: company.id })).status, 404);
check('opportunité avec son contact -> 404', (await s.post('/deals', { title: 'X', contactId: contact.id })).status, 404);
check('activité sur son opportunité -> 404', (await s.post('/activities', { subject: 'X', dealId: deal.id })).status, 404);
check('devis lié à son opportunité -> 404', (await s.post('/documents', { type: 'QUOTE', companyId: mine.id, dealId: deal.id, lines: [line(1)] })).status, 404);
const imp = (await s.post('/import/contacts', { rows: [{ firstName: 'Imp', lastName: run, companyName: `Secret ${run}` }] })).data;
check('import : pas de rattachement à son entreprise', [imp.created, imp.companiesCreated], [1, 1]);
check('sa propre fiche reste utilisable', (await s.post('/documents', { type: 'QUOTE', companyId: mine.id, lines: [line(1)] })).status, 201);
check('notes internes absentes d’un document', 'notes' in (await quote()).company, false);

console.log('Facturation : demandes simultanées');
{
  const d = await issued();
  const r = await times(8, () => a.post(`/documents/${d.id}/payments`, { amount: 120 }));
  const after = (await a.get(`/documents/${d.id}`)).data;
  check('8 paiements : un seul passe', [statuses(r)[201], after.payments.length, Number(after.amountPaid), after.status], [1, 1, 120, 'PAID']);
  const c = await times(8, () => a.post(`/documents/${d.id}/credit-note`));
  check('8 avoirs : un seul', statuses(c), { 201: 1, 409: 7 });
  const q = await sent();
  check('8 conversions : une seule facture', statuses(await times(8, () => a.post(`/documents/${q.id}/convert`))), { 201: 1, 409: 7 });
  const e = await invoice();
  const nums = (await times(8, () => a.patch(`/documents/${e.id}`, { status: 'SENT' }))).map((x) => x.data.number).filter(Boolean);
  const next = (await issued()).number;
  check('8 émissions : un seul numéro consommé', [new Set(nums).size, Number(next.slice(-4)) - Number(nums[0].slice(-4))], [1, 1]);
  const p = await issued();
  const paid = await times(6, () => a.patch(`/documents/${p.id}`, { status: 'PAID' }));
  check('« Soldée » en rafale : un seul paiement', [paid.some((x) => x.status === 200), (await a.get(`/documents/${p.id}`)).data.payments.length], [true, 1]);
  check('facture payée -> émise refusé', (await a.patch(`/documents/${p.id}`, { status: 'SENT' })).status, 409);
}

console.log('Facturation : règles');
{
  const neg = await invoice({}, [line(-100)]);
  check('facture négative non émise -> 409', (await a.patch(`/documents/${neg.id}`, { status: 'SENT' })).status, 409);
  check('échéance avant émission -> 400', (await a.post('/documents', { type: 'INVOICE', companyId: company.id, issueDate: day(0), dueDate: day(-3), lines: [line(1)] })).status, 400);
  check('le numéro suit l’année du document', (await issued({ issueDate: '2024-12-31', dueDate: '2025-01-30' })).number.startsWith('FAC-2024-'), true);
  const q = await sent();
  await a.patch(`/documents/${q.id}`, { status: 'CANCELLED' });
  check('devis annulé -> envoyé refusé', (await a.patch(`/documents/${q.id}`, { status: 'SENT' })).status, 409);
  for (const [name, quantity] of [['null', null], ['[]', []], ['true', true]]) check(`quantité ${name} -> 400`, (await a.post('/documents', { type: 'QUOTE', companyId: company.id, lines: [{ ...line(1), quantity }] })).status, 400);
  check('montant démesuré -> 400', (await a.post('/documents', { type: 'QUOTE', companyId: company.id, lines: [line(1e11, 20, 1e9)] })).status, 400);
}

console.log('Acomptes');
{
  const q = await sent([line(1000, 20), line(500, 10)]);
  const dep = (await a.post(`/documents/${q.id}/deposit`, { percent: 30 })).data;
  check('30 % : une ligne par taux de TVA', [dep.isDeposit, dep.lines.length, Number(dep.subtotal), Number(dep.total)], [true, 2, 450, 525]);
  check('solde refusé tant que l’acompte est en brouillon -> 409', (await a.post(`/documents/${q.id}/convert`)).status, 409);
  await a.patch(`/documents/${dep.id}`, { status: 'SENT' });
  check('acomptes au-delà du devis -> 409', (await a.post(`/documents/${q.id}/deposit`, { percent: 80 })).status, 409);
  const fin = (await a.post(`/documents/${q.id}/convert`)).data;
  check('solde = devis − acompte', [Number(fin.total), Number(dep.total) + Number(fin.total), Number(q.total)], [1225, 1750, 1750]);
  check('avoir sur l’acompte déjà déduit -> 409', (await a.post(`/documents/${dep.id}/credit-note`)).status, 409);
  await a.del(`/documents/${fin.id}`);
  check('après suppression du solde, avoir possible', (await a.post(`/documents/${dep.id}/credit-note`)).status, 201);
  check('solde refait sans l’acompte annulé', Number((await a.post(`/documents/${q.id}/convert`)).data.total), 1750);
}

console.log('Devis en ligne');
{
  const pub = new Session();
  const q = await sent([line(1000)], { dealId: deal.id });
  const { path } = (await a.post(`/documents/${q.id}/share`)).data;
  const api = `/public/quotes/${path.slice(3)}`;
  const seen = await pub.get(api);
  check('lisible sans compte, sans donnée interne', [seen.status, seen.data.number, /CONFIDENTIEL|FR-SECRET|passwordHash/.test(JSON.stringify(seen.data))], [200, q.number, false]);
  check('PDF public', (await pub.get(`${api}/pdf`)).headers.get('content-type'), 'application/pdf');
  check('lien falsifié -> 404', (await pub.get(`${api.slice(0, -2)}xx`)).status, 404);
  check('identifiant seul -> 404', (await pub.get(`/public/quotes/${q.id}`)).status, 404);
  check('8 réponses simultanées : une seule', statuses(await times(8, () => pub.post(`${api}/decision`, { decision: 'ACCEPTED', name: 'Jean Client' }))), { 200: 1, 409: 7 });
  const after = (await a.get(`/documents/${q.id}`)).data;
  check('devis accepté, signataire noté, opportunité gagnée', [after.status, after.decidedBy, (await a.get(`/deals/${deal.id}`)).data.stage], ['ACCEPTED', 'Jean Client', 'WON']);
  check('responsable prévenu', (await a.get('/notifications')).data.items.some((n) => n.kind === 'QUOTE_ACCEPTED' && n.params.number === q.number), true);
  check('client nommé dans l’historique', (await a.get(`/audit/document/${q.id}`)).data.some((e) => e.action === 'ACCEPT' && e.userName.startsWith('Jean Client')), true);
  await a.del(`/documents/${q.id}/share`);
  check('lien fermé -> 404', (await pub.get(api)).status, 404);
  const again = (await a.post(`/documents/${q.id}/share`)).data.path;
  check('nouveau partage : nouvelle adresse', [again !== path, (await pub.get(api)).status], [true, 404]);
  const old = await sent([line(10)], { issueDate: day(-40), dueDate: day(-5) });
  const o = `/public/quotes/${(await a.post(`/documents/${old.id}/share`)).data.path.slice(3)}`;
  check('devis expiré non acceptable -> 409', [(await pub.get(o)).data.expired, (await pub.post(`${o}/decision`, { decision: 'ACCEPTED', name: 'Jean' })).status], [true, 409]);
}

console.log('Factures récurrentes');
{
  const base = { name: `Maintenance ${run}`, companyId: company.id, everyMonths: 1, nextDate: day(0), autoIssue: true, autoEmail: false, lines: [line(50)] };
  const r = (await a.post('/recurring', base)).data;
  await Promise.all([a.post('/automations/run'), a.post('/automations/run')]);
  const got = (await a.get(`/recurring/${r.id}`)).data;
  check('une facture émise, échéance avancée', [got.documents.length, got.documents[0]?.status, got.nextDate.slice(0, 10) > day(20)], [1, 'SENT', true]);
  check('échéance passée -> 400', (await a.post('/recurring', { ...base, nextDate: day(-2) })).status, 400);
  check('email sans émission -> 400', (await a.post('/recurring', { ...base, autoIssue: false, autoEmail: true })).status, 400);
  check('client d’un collègue -> 404', (await s.post('/recurring', { ...base, autoIssue: false })).status, 404);
  check('récurrence d’un collègue invisible -> 404', (await s.get(`/recurring/${r.id}`)).status, 404);
  check('pause', (await a.patch(`/recurring/${r.id}`, { active: false })).data.active, false);
}

console.log('Automatisations');
{
  const rule = async (type, config) => (await a.post('/automations', { type, name: `${type} ${run}`, config })).data;
  const rules = [await rule('DEAL_STAGE', { stage: 'PROPOSAL', subject: 'Préparer le devis', activity: 'TASK', dueInDays: 2 }), await rule('INVOICE_OVERDUE', { days: 3, mode: 'TASK' }), await rule('QUOTE_PENDING', { days: 7, subject: 'Rappeler' })];
  const d = (await a.post('/deals', { title: `Auto ${run}`, amount: 1 })).data;
  for (const stage of ['PROPOSAL', 'NEGOTIATION', 'PROPOSAL']) await a.patch(`/deals/${d.id}`, { stage });
  check('étape atteinte deux fois : une seule tâche ouverte', (await a.get(`/deals/${d.id}`)).data.activities.map((x) => x.subject), [`Préparer le devis – Auto ${run}`]);
  const late = await issued({ issueDate: day(-10), dueDate: day(-3) });
  const older = await issued({ issueDate: day(-60), dueDate: day(-30) });
  const fresh = await issued({ issueDate: day(-10), dueDate: day(-2) });
  const waiting = await sent([line(1)], { issueDate: day(-7), dueDate: day(20) });
  await a.post('/automations/run');
  await a.post('/automations/run');
  const subjects = (await a.get(`/activities?companyId=${company.id}`)).data.map((x) => x.subject);
  const n = (num) => subjects.filter((x) => x.includes(num)).length;
  check('échue depuis 3 j : une tâche, même après deux passages', n(late.number), 1);
  check('déjà très en retard à l’activation : ignorée', n(older.number), 0);
  check('échue depuis 2 j : pas encore', n(fresh.number), 0);
  check('devis sans réponse : une tâche', n(waiting.number), 1);
  check('commercial -> 403', (await s.get('/automations')).status, 403);
  check('réglage invalide -> 400', (await a.post('/automations', { type: 'DEAL_STALE', name: 'x', config: { days: -1, subject: 'x' } })).status, 400);
  for (const r of rules) await a.del(`/automations/${r.id}`);
}

console.log('Agenda');
{
  const act = (await a.post('/activities', { type: 'MEETING', subject: `Réunion; projet, ${run}`, dueDate: new Date(Date.now() + 864e5).toISOString(), duration: 90 })).data;
  const cal = (await a.get(`/calendar?from=${day(-1)}&to=${day(30)}`)).data;
  check('activité et échéances présentes', [cal.activities.some((x) => x.id === act.id), cal.documents.length > 0], [true, true]);
  check('période trop longue -> 400', (await a.get(`/calendar?from=${day(0)}&to=${day(200)}`)).status, 400);
  const { path } = (await a.post('/calendar/feed')).data;
  const pub = new Session();
  const ics = await pub.get(path.replace('/api', ''));
  check('agenda partagé lisible sans session', [ics.status, ics.data.includes(`SUMMARY:Réunion\\; projet\\, ${run}`), ics.data.includes('END:VCALENDAR')], [200, true, true]);
  await a.post('/calendar/feed');
  check('nouvelle adresse : l’ancienne est fermée -> 404', (await pub.get(path.replace('/api', ''))).status, 404);
  await a.del('/calendar/feed');
  check('activité d’un collègue -> 404', (await s.get(`/calendar/activities/${act.id}/ics`)).status, 404);
}

console.log('Doublons');
{
  const k = (await a.post('/companies', { name: `Dupont & Fils ${run} SARL`, city: 'Oran' })).data;
  const d = (await a.post('/companies', { name: `S.A.R.L. DUPONT et fils ${run}`.replace('et', '&'), phone: '+33 6 12 34 56 78' })).data;
  const ct = (await a.post('/contacts', { firstName: 'A', lastName: `B${run}`, companyId: d.id, phone: '06.99.88.77.66' })).data;
  const ct2 = (await a.post('/contacts', { firstName: 'Autre', lastName: `Nom${run}`, phone: '+33 6 99 88 77 66', status: 'CUSTOMER' })).data;
  const has = (g, ...ids) => g.groups.some((x) => ids.every((i) => x.items.some((y) => y.id === i)));
  check('entreprise retrouvée malgré la forme juridique', has((await a.get('/duplicates/company')).data, k.id, d.id), true);
  check('contact retrouvé par téléphone', has((await a.get('/duplicates/contact')).data, ct.id, ct2.id), true);
  check('commercial : fiches d’autrui -> 404', (await s.post('/duplicates/company/merge', { keepId: mine.id, mergeIds: [d.id] })).status, 404);
  await a.post('/duplicates/company/merge', { keepId: k.id, mergeIds: [d.id] });
  const m = (await a.get(`/companies/${k.id}`)).data;
  check('fusion : champs complétés, contact repris', [m.city, m.phone, m.contacts.map((c) => c.id), (await a.get(`/companies/${d.id}`)).status], ['Oran', '+33 6 12 34 56 78', [ct.id], 404]);
  await a.post('/duplicates/contact/merge', { keepId: ct.id, mergeIds: [ct2.id] });
  check('fusion : statut le plus avancé', (await a.get(`/contacts/${ct.id}`)).data.status, 'CUSTOMER');
}

console.log('Comptes et droits');
{
  const role = (await a.post('/roles', { name: `Gestion ${run}`, scope: 'OWN', permissions: ['admin.users', 'admin.roles', 'contacts.view'] })).data;
  const rh = await mk('rh', role.id);
  const r = new Session();
  await r.login(rh.email, PW);
  const admin = (await a.get('/auth/me')).data;
  check('créer un administrateur -> 403', (await r.post('/users', { email: `x-${run}@test.local`, name: 'x', roleId: 'role_admin', password: PW })).status, 403);
  check('changer le mot de passe d’un administrateur -> 403', (await r.patch(`/users/${admin.id}`, { password: PW })).status, 403);
  check('lien de réinitialisation d’un administrateur -> 403', (await r.post(`/users/${admin.id}/reset-link`)).status, 403);
  check('étendre son propre rôle -> 403', (await r.patch(`/roles/${role.id}`, { permissions: ['admin.settings'] })).status, 403);
  check('créer un rôle plus étendu -> 403', (await r.post('/roles', { name: `y${run}`, scope: 'ALL', permissions: ['contacts.view'] })).status, 403);
  check('gérer un compte de même niveau', (await r.post('/users', { email: `z-${run}@test.local`, name: 'z', roleId: role.id, password: PW })).status, 201);

  const u = await mk('session', 'role_readonly');
  const one = new Session(); const two = new Session();
  await one.login(u.email, PW); await two.login(u.email, PW);
  await one.post('/auth/password', { currentPassword: PW, newPassword: `${PW}b` });
  check('mot de passe changé : autre session fermée, la sienne gardée', [(await two.get('/auth/me')).status, (await one.get('/auth/me')).status], [401, 200]);
  await a.patch(`/users/${u.id}`, { active: false }); await a.patch(`/users/${u.id}`, { active: true });
  check('désactivé puis réactivé : session toujours fermée', (await one.get('/auth/me')).status, 401);
  const link = (await a.post(`/users/${u.id}/reset-link`)).data.path.split('#')[1];
  const rs = await times(5, (i) => new Session().post('/auth/reset', { token: link, password: `${PW}-r${i}` }));
  check('lien de réinitialisation : une seule utilisation', statuses(rs), { 200: 1, 400: 4 });

  const t = await mk('totp', 'role_readonly');
  const z = new Session();
  await z.login(t.email, PW);
  check('2FA : mot de passe exigé -> 400', (await z.post('/auth/2fa/setup', { password: 'faux' })).status, 400);
  const { secret, qr } = (await z.post('/auth/2fa/setup', { password: PW })).data;
  const on = (await z.post('/auth/2fa/enable', { code: totp(secret, -1) })).data;
  check('2FA activée, 10 codes de secours', [qr.startsWith('data:image/png'), on.recoveryCodes?.length], [true, 10]);
  const y = new Session();
  const step1 = await y.login(t.email, PW);
  check('mot de passe seul : pas de session', [step1.data.twoFactor, (await y.get('/auth/me')).status], [true, 401]);
  check('le ticket n’est pas une session', (await y.req('GET', '/auth/me', undefined, { cookie: `crm_token=${step1.data.ticket}` })).status, 401);
  const c = totp(secret);
  check('même code envoyé 3 fois : un seul passe', statuses(await times(3, () => new Session().post('/auth/login/2fa', { ticket: step1.data.ticket, code: c }))), { 200: 1, 401: 2 });
  check('code de secours, une seule fois', [(await y.post('/auth/login/2fa', { ticket: step1.data.ticket, code: on.recoveryCodes[0] })).status, (await y.post('/auth/login/2fa', { ticket: step1.data.ticket, code: on.recoveryCodes[0] })).status], [200, 401]);
  check('secret jamais renvoyé', /totpSecret|recoveryCodes|calendarHash|passwordHash/.test(JSON.stringify((await a.get('/users')).data)), false);
  check('retrait par l’administrateur', [(await a.post(`/users/${t.id}/reset-2fa`)).status, (await new Session().login(t.email, PW)).data.twoFactor ?? false], [200, false]);
}

console.log('Exports et entrées');
{
  await a.post('/contacts', { firstName: '=HYPERLINK("http://x")', lastName: run, phone: '+33 6 00 00 00 00' });
  const csv = (await a.get('/export/contacts')).data;
  check('formule neutralisée, téléphone intact', [csv.includes(`"'=HYPERLINK`), csv.includes(';+33 6 00 00 00 00;')], [true, true]);
  const bad = (await a.post('/import/products', { rows: [{ name: `P1 ${run}`, unitPrice: 5 }, { name: `P2 ${run}`, unitPrice: 1e300 }, { name: `P3 ${run}`, unitPrice: 5, taxRate: -50 }] })).data;
  check('import : ligne hors limites signalée, les autres passent', [bad.created, bad.errors.map((e) => e.row)], [1, [3, 4]]);
  check('octet nul -> 400', [(await a.post('/contacts', { firstName: 'a\u0000b', lastName: 'x' })).status, (await a.get('/contacts?q=%00')).status], [400, 400]);
  check('page, date et adresse absurdes sans erreur 500', [(await a.get('/contacts?page=1e300')).status, (await a.post('/deals', { title: 'x', expectedCloseDate: '9999-12-31' })).status, (await a.get('/contacts/%E0%A4%A')).status], [200, 400, 400]);
  const r = await new Session().req('GET', '/health');
  check('politique de contenu active', /script-src 'self'/.test(r.headers.get('content-security-policy') ?? ''), true);
  const big = await a.post('/documents', { type: 'QUOTE', companyId: 'x', lines: Array.from({ length: 5000 }, () => ({})) });
  check('réponse d’erreur bornée', [big.status, JSON.stringify(big.data).length < 5000], [400, true]);
}

console.log('Second passage de l’agent de sécurité');
{
  const long = `${'a'.repeat(499)}😀 fin`;
  const c = (await a.post('/companies', { name: `Emoji ${run}` })).data;
  check('texte long avec emoji : modifié et journalisé', [(await a.patch(`/companies/${c.id}`, { notes: long })).status, (await a.get(`/audit/company/${c.id}`)).data.some((x) => x.action === 'UPDATE')], [200, true]);
  check('moitié d’emoji -> 400', (await a.req('POST', '/contacts', '{"firstName":"\\ud800","lastName":"x"}')).status, 400);
  check('agenda : année absurde -> 400', (await a.get('/calendar?from=-200000-01-01T00:00:00Z&to=-200000-01-05T00:00:00Z')).status, 400);

  const r = (await a.post('/recurring', { name: `Reprise ${run}`, companyId: company.id, everyMonths: 1, nextDate: day(0), autoIssue: false, autoEmail: false, lines: [line(10)] })).data;
  await a.post('/automations/run');
  check('récurrence : échéance déjà facturée -> 409', (await a.patch(`/recurring/${r.id}`, { nextDate: day(0) })).status, 409);
  await a.del(`/recurring/${r.id}`);

  check('plus de 2 décimales -> 400', [(await a.post('/documents', { type: 'QUOTE', companyId: company.id, lines: [line(1000, 20, 0.125)] })).status, (await a.post('/documents', { type: 'QUOTE', companyId: company.id, lines: [line(1000, 5.555)] })).status, (await a.post('/documents', { type: 'QUOTE', companyId: company.id, lines: [line(33.33, 5.5, 1.15)] })).status], [400, 400, 201]);
  const q = await sent([line(200.3, 10)]);
  const dep = (await a.post(`/documents/${q.id}/deposit`, { percent: 50 })).data;
  await a.patch(`/documents/${dep.id}`, { status: 'SENT' });
  const rest = (await a.post(`/documents/${q.id}/convert`)).data;
  check('acompte + solde = devis, au centime', (Number(dep.total) + Number(rest.total)).toFixed(2), Number(q.total).toFixed(2));
  const q2 = await sent([line(1000)]);
  const d2 = (await a.post(`/documents/${q2.id}/deposit`, { percent: 30 })).data;
  check('acompte gonflé au-delà du devis -> 409', (await a.patch(`/documents/${d2.id}`, { lines: [line(5000)] })).status, 409);

  const role = (await a.post('/roles', { name: `Devis seuls ${run}`, scope: 'ALL', permissions: ['quotes.view', 'companies.view'] })).data;
  const viewer = await mk('devis', role.id);
  const v = new Session();
  await v.login(viewer.email, PW);
  check('factures liées masquées sans droit', [(await v.get(`/documents/${q2.id}`)).data.derived.length, (await a.get(`/documents/${q2.id}`)).data.derived.length], [0, 1]);

  await a.post(`/automations`, { type: 'DEAL_STAGE', name: `Rafale ${run}`, config: { stage: 'NEGOTIATION', subject: 'Rafale', activity: 'TASK', dueInDays: 1 } }).then(async ({ data }) => {
    const d = (await a.post('/deals', { title: `Rafale ${run}`, amount: 1 })).data;
    await times(8, () => a.patch(`/deals/${d.id}`, { stage: 'NEGOTIATION' }));
    check('étape atteinte 8 fois en même temps : une tâche', (await a.get(`/deals/${d.id}`)).data.activities.length, 1);
    await a.del(`/automations/${data.id}`);
  });

  const u = await mk('lien', 'role_readonly');
  const token = (await a.post(`/users/${u.id}/reset-link`)).data.path.split('#')[1];
  const m = new Session();
  await m.login(u.email, PW);
  await m.post('/auth/password', { currentPassword: PW, newPassword: `${PW}-b` });
  check('ancien lien annulé par un changement de mot de passe', (await new Session().post('/auth/reset', { token, password: `${PW}-c` })).status, 400);
  const me = (await a.get('/auth/me')).data.id;
  check('son propre compte : passer par « Mon compte »', [(await a.post(`/users/${me}/reset-link`)).status, (await a.post(`/users/${me}/reset-2fa`)).status, (await a.patch(`/users/${me}`, { password: PW })).status], [400, 400, 400]);

  const [k1, k2] = [(await a.post('/companies', { name: `Fusion ${run}`, email: 'garde@example.test', notes: 'n'.repeat(3000) })).data, (await a.post('/companies', { name: `Fusion SARL ${run}`, email: 'perdu@example.test', notes: 'm'.repeat(3000) })).data];
  check('fusion : notes trop longues -> 409, rien de perdu', [(await a.post('/duplicates/company/merge', { keepId: k1.id, mergeIds: [k2.id] })).status, (await a.get(`/companies/${k2.id}`)).status], [409, 200]);
  await a.patch(`/companies/${k2.id}`, { notes: 'court' });
  await a.post('/duplicates/company/merge', { keepId: k1.id, mergeIds: [k2.id] });
  check('fusion : valeur écartée gardée au journal', JSON.stringify((await a.get(`/audit?q=${encodeURIComponent(`Fusion SARL ${run}`)}`)).data).includes('perdu@example.test'), true);
}

console.log('Limite d’essais (en dernier : bloque cette adresse 15 minutes)');
{
  const r = statuses(await times(25, () => new Session().login('commercial@crm.local', 'faux')));
  check('25 essais simultanés : 10 évalués au plus', [r[401] <= 10, r[401] + r[429]], [true, 25]);
  check('X-Forwarded-For sans effet', (await new Session().req('POST', '/auth/login', { email: 'commercial@crm.local', password: 'faux' }, { 'x-forwarded-for': '9.9.9.9' })).status, 429);
}

console.log(`\n${passed} ok, ${failed} en échec`);
process.exit(failed ? 1 : 0);
