import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { newPersons, newTicketDetails, newTickets } from '../../src/db/schema/entities.js';
import { createKit, uid, type Kit } from '../repositories/kit.js';
import { ADMIN_BASE, makeApps, type Apps } from './harness.js';

const T = `${ADMIN_BASE}/Ticket`;

describe.skipIf(!TEST_MYSQL_URL)('admin API: tickets (real MySQL, fake e-mail)', () => {
  let k: Kit, x: Apps;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(async () => { await k.reset(); x = makeApps(k); });

  const client = async (name = 'Cleo Client', active = true) => {
    const id = uid();
    const row = newPersons({ id, name, email: `${id}@client.test`, password: Buffer.alloc(0), isClient: 1 });
    await k.repos.persons.insert(row, id);
    if (!active) { row.isActive = false; await k.repos.persons.update(row, id); }
    return { id, email: row.email!, name };
  };
  const ticket = async (personId: string, subject: string, over: Partial<ReturnType<typeof newTickets>> = {}, at?: string) => {
    if (at) k.clock.now = new Date(at);
    const row = newTickets({ id: uid(), personId, ticketSubject: subject, status: 'NEW', isArchivedByUser: false, isArchivedByAdmin: false, ...over });
    await k.repos.tickets.insert(row, personId);
    return row;
  };
  const mails = () => x.transport.sent;

  it.each([
    ['get', 'my/active'], ['get', 'my/archived'], ['get', `edit/ticket/${uid()}`], ['get', `download/attachment/${uid()}`],
    ['post', 'create/new'], ['post', 'update'], ['post', `make/archived/${uid()}`], ['post', `make/active/${uid()}`], ['post', `highlight/${uid()}/2`],
  ] as const)('%s %s needs an admin session', async (verb, route) => {
    await x.adminAgent()[verb](`${T}/${route}`).send({}).expect(401);
    const c = await x.loginCustomer();
    await c.agent[verb](`${T}/${route}`).send({}).expect(401);
  });

  it('state-changing routes are POST only (the old GET links are gone)', async () => {
    const { agent } = await x.loginAdmin();
    for (const route of [`make/archived/${uid()}`, `make/active/${uid()}`, `highlight/${uid()}/1`]) await agent.get(`${T}/${route}`).expect(404);
  });

  it('create/new: ticket NEW for the client, first message from the admin, client notification, escaped e-mail to the CLIENT with a View Ticket link', async () => {
    const c = await client('Cleo <b>Client</b>');
    const admin = await x.loginAdmin({ name: 'Ada Admin' });
    const res = await admin.agent.post(`${T}/create/new`).send({
      personId: c.id, ticketSubject: 'Fees <script>alert(1)</script>', ticketConversation: 'Hello & welcome', attachment: Buffer.from('zip').toString('base64'), fileName: 'a.pdf',
    }).expect(200);
    const id = res.body as string;
    const t = (await k.repos.tickets.get((r) => r.id === id))[0]!;
    expect(t).toMatchObject({ personId: c.id, status: 'NEW', ticketSubject: 'Fees <script>alert(1)</script>', isArchivedByAdmin: false, isArchivedByUser: false });
    const d = (await k.repos.ticketDetails.get((r) => r.ticketId === id))[0]!;
    expect(d).toMatchObject({ backendPersonId: admin.id, ticketConversation: 'Hello & welcome', fileName: 'a.pdf', personId: c.id });
    expect(d.attachment.toString()).toBe('zip');
    const n = (await k.repos.notifications.get((r) => r.personId === c.id))[0]!;
    expect(n).toMatchObject({ highlightColor: 1, isDismissed: false, notificationMessage: 'A new ticket with this number was opened for you by our support team.', notificationId: String(t.readableTicketId) });
    expect(mails()).toHaveLength(1);
    const m = mails()[0]!;
    expect(m.toAddresses[0]).toContain(c.email);
    expect(m.subject).toBe(`NEW Ticket - [ ${t.readableTicketId} ] - Refunzo`);
    expect(m.html).toContain('Fees &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(m.html).toContain('Hello &amp; welcome');
    expect(m.html).not.toContain('<script>');
    expect(m.html).toContain(`https://refunzo.estorefactory.com/app?returnUrl=/app/edittickets/${id}`);
  });

  it('create/new refuses a missing / unknown / inactive client', async () => {
    const gone = await client('Gone', false);
    const { agent } = await x.loginAdmin();
    for (const personId of [null, '00000000-0000-0000-0000-000000000000', uid(), gone.id]) {
      await agent.post(`${T}/create/new`).send({ personId, ticketSubject: 's', ticketConversation: 'c', attachment: '', fileName: null }).expect(400);
    }
    expect(await k.repos.tickets.get(() => true)).toHaveLength(0);
  });

  it('my/active and my/archived: newest first with the client name; tickets of deactivated clients stay listed and a NULL archive flag counts as active (fix ADMIN_QUIRKS 10)', async () => {
    const a = await client('Alpha Co'), b = await client('Beta Co'), off = await client('Off Co', false);
    await ticket(a.id, 'old', {}, '2026-03-01T10:00:00Z');
    await ticket(b.id, 'new', { highlightColor: 3, status: 'OPEN' }, '2026-03-05T10:00:00Z');
    await ticket(a.id, 'arch', { isArchivedByAdmin: true }, '2026-03-03T10:00:00Z');
    await ticket(off.id, 'of-inactive', {}, '2026-03-04T10:00:00Z');
    await ticket(a.id, 'null-flag', { isArchivedByAdmin: null }, '2026-03-06T10:00:00Z');
    const one = await x.loginAdmin(), two = await x.loginAdmin();
    for (const who of [one, two]) {
      const act = (await who.agent.get(`${T}/my/active`).expect(200)).body as Record<string, unknown>[];
      expect(act.map((r) => [r.ticketSubject, r.personName, r.isArchived])).toEqual([
        ['null-flag', 'Alpha Co', false], ['new', 'Beta Co', false], ['of-inactive', 'Off Co', false], ['old', 'Alpha Co', false],
      ]);
      expect(act[1]).toMatchObject({ highlightColor: 3, status: 'OPEN', personId: b.id });
      expect(act[1]!.readableTicketId).toBeGreaterThan(0);
    }
    const arc = (await one.agent.get(`${T}/my/archived`).expect(200)).body as Record<string, unknown>[];
    expect(arc.map((r) => [r.ticketSubject, r.isArchived])).toEqual([['arch', true]]);
  });

  it('make/archived and make/active flip IsArchivedByAdmin, stamp the admin and mail the client "Archive" / "Unarchive"; an unknown ticket is a quiet no-op', async () => {
    const c = await client(); const t = await ticket(c.id, 'Subj');
    const admin = await x.loginAdmin();
    expect((await admin.agent.post(`${T}/make/archived/${t.id}`).expect(200)).body).toBe(true);
    let row = (await k.repos.tickets.get((r) => r.id === t.id))[0]!;
    expect(row).toMatchObject({ isArchivedByAdmin: true, modifiedBy: admin.id });
    expect(mails().at(-1)!.subject).toBe(`Archive Ticket - [ ${t.readableTicketId} ] - Refunzo`);
    expect((await admin.agent.post(`${T}/make/active/${t.id}`).expect(200)).body).toBe(true);
    row = (await k.repos.tickets.get((r) => r.id === t.id))[0]!;
    expect(row.isArchivedByAdmin).toBe(false);
    expect(mails().at(-1)!.subject).toContain('Unarchive Ticket');
    const before = mails().length;
    expect((await admin.agent.post(`${T}/make/archived/${uid()}`).expect(200)).body).toBe(true);
    expect(mails()).toHaveLength(before);
  });

  it('edit/ticket: the conversation oldest first with who wrote it; the empty Guid answers the empty model; an unknown ticket too', async () => {
    const c = await client('Cleo Client'); const t = await ticket(c.id, 'Subj');
    const admin = await x.loginAdmin({ name: 'Ada Admin' });
    k.clock.now = new Date('2026-03-04T10:00:00Z');
    await k.repos.ticketDetails.insert(newTicketDetails({ id: uid(), ticketId: t.id, personId: c.id, ticketConversation: 'from client', attachment: Buffer.alloc(0) }), c.id);
    k.clock.now = new Date('2026-03-04T11:00:00Z');
    await k.repos.ticketDetails.insert(newTicketDetails({ id: uid(), ticketId: t.id, backendPersonId: admin.id, ticketConversation: 'from admin', attachment: Buffer.from('x'), fileName: 'f.txt' }), admin.id);
    const vm = (await admin.agent.get(`${T}/edit/ticket/${t.id}`).expect(200)).body;
    expect(vm).toMatchObject({ ticketId: t.id, ticketSubject: 'Subj', status: 'NEW' });
    expect(vm.ticketDetails.map((m: Record<string, unknown>) => [m.messageFrom, m.message, m.isUser, m.isAttchment, m.fileName])).toEqual([
      ['Cleo Client', 'from client', true, false, ''], ['Ada Admin', 'from admin', false, true, 'f.txt'],
    ]);
    expect((await admin.agent.get(`${T}/edit/ticket/00000000-0000-0000-0000-000000000000`).expect(200)).body).toMatchObject({ ticketSubject: '', ticketDetails: [] });
    expect((await admin.agent.get(`${T}/edit/ticket/${uid()}`).expect(200)).body).toMatchObject({ ticketSubject: '' });
    await admin.agent.get(`${T}/edit/ticket/not-a-guid`).expect(400);
  });

  it('download/attachment: the stored bytes (octet-stream with the file name), the zip default for old rows, 404 for an unknown message', async () => {
    const c = await client(); const t = await ticket(c.id, 'S');
    const a = await x.loginAdmin();
    const withName = uid(), old = uid();
    await k.repos.ticketDetails.insert(newTicketDetails({ id: withName, ticketId: t.id, personId: c.id, attachment: Buffer.from('PDFDATA'), fileName: 'report.pdf' }), c.id);
    await k.repos.ticketDetails.insert(newTicketDetails({ id: old, ticketId: t.id, personId: c.id, attachment: Buffer.from('ZIPDATA'), fileName: null }), c.id);
    const r1 = await a.agent.get(`${T}/download/attachment/${withName}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); }).expect(200);
    expect(r1.body.toString()).toBe('PDFDATA');
    expect(r1.headers['content-type']).toMatch(/application\/octet-stream/);
    expect(r1.headers['content-disposition']).toContain('report.pdf');
    const r2 = await a.agent.get(`${T}/download/attachment/${old}`).expect(200);
    expect(r2.headers['content-type']).toMatch(/application\/zip/);
    expect(r2.headers['content-disposition']).toContain('Attachment.zip');
    await a.agent.get(`${T}/download/attachment/${uid()}`).expect(404);
  });

  it('update (admin reply): status OPEN / CLOSED, message stored under the admin, client notification, mail to the client; an unknown ticket is a 400', async () => {
    const c = await client(); const t = await ticket(c.id, 'Subj', { status: 'NEW' });
    const admin = await x.loginAdmin();
    await admin.agent.post(`${T}/update`).send({ ticketId: t.id, conversation: 'Working on it', attachmentData: '', isClosed: false, backendPersonId: uid(), fileName: '' }).expect(200);
    let row = (await k.repos.tickets.get((r) => r.id === t.id))[0]!;
    expect(row).toMatchObject({ status: 'OPEN', modifiedBy: admin.id });
    const d = (await k.repos.ticketDetails.get((r) => r.ticketId === t.id))[0]!;
    expect(d).toMatchObject({ backendPersonId: admin.id, personId: null, ticketConversation: 'Working on it', fileName: null }); // the body's backendPersonId is ignored
    const n = (await k.repos.notifications.get((r) => r.personId === c.id))[0]!;
    expect(n).toMatchObject({ backendPersonId: admin.id, notificationMessage: 'The ticket with this id was created / updated.', notificationId: String(t.readableTicketId) });
    expect(mails().at(-1)!.subject).toBe(`OPEN Ticket - [ ${t.readableTicketId} ] - Refunzo`);
    expect(mails().at(-1)!.html).toContain('Working on it');
    await admin.agent.post(`${T}/update`).send({ ticketId: t.id, conversation: 'Done', attachmentData: '', isClosed: true, backendPersonId: admin.id, fileName: null }).expect(200);
    row = (await k.repos.tickets.get((r) => r.id === t.id))[0]!;
    expect(row.status).toBe('CLOSED');
    await admin.agent.post(`${T}/update`).send({ ticketId: uid(), conversation: 'x', attachmentData: '', isClosed: false, backendPersonId: admin.id, fileName: null }).expect(400);
  });

  it('highlight: POST sets the colour (stamped with the admin) and sends NO e-mail', async () => {
    const c = await client(); const t = await ticket(c.id, 'S');
    const admin = await x.loginAdmin();
    await admin.agent.post(`${T}/highlight/${t.id}/3`).expect(200);
    expect((await k.repos.tickets.get((r) => r.id === t.id))[0]).toMatchObject({ highlightColor: 3, modifiedBy: admin.id });
    expect(mails()).toHaveLength(0);
    await admin.agent.post(`${T}/highlight/${uid()}/3`).expect(200);
  });

  it('a failing e-mail does not fail the request', async () => {
    const c = await client(); const t = await ticket(c.id, 'S');
    const admin = await x.loginAdmin();
    x.transport.send = async () => { throw new Error('ses down'); };
    await admin.agent.post(`${T}/make/archived/${t.id}`).expect(200);
  });
});
