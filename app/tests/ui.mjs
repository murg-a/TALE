// L'interfaccia in un browser vero, senza schermo e con la chitarra registrata.
// Uso: node app/tests/ui.mjs   (serve Playwright; CHROME=<percorso> per usare un altro browser)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname } from 'node:path';
import test, { after, before } from 'node:test';

const { chromium } = createRequire(import.meta.url)('playwright');
const REPO = new URL('../../', import.meta.url);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };

const server = createServer((req, res) => {
  const path = req.url === '/' ? 'index.html' : req.url.slice(1).split('?')[0];
  try {
    const body = readFileSync(new URL(path, REPO));
    res.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
});

let browser;
let page;
const errors = [];
const value = (id) => page.evaluate((i) => window.guitamp.call('savePreset', '').then((t) => JSON.parse(t).params[i]), id);
const preset = () => page.textContent('.preset-name');
const note = () => page.textContent('.preset small');
/** Aspetta che una condizione diventi vera. */
async function until(what, check) {
  for (const end = Date.now() + 10000; Date.now() < end; await page.waitForTimeout(30)) if (await check()) return;
  assert.fail(`non è successo: ${what}`);
}

before(async () => {
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--autoplay-policy=no-user-gesture-required'] });
  page = await browser.newPage({ viewport: { width: 1320, height: 880 } });
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForSelector('.chain');
});
after(async () => {
  await browser?.close();
  server.close();
});

test('parte dal preset Default', async () => {
  assert.equal(await preset(), 'Default');
  assert.equal(await note(), '');
  assert.equal(await value('amp.model'), 'eclipse');
});

test('la catena apre le schermate, e il doppio clic accende', async () => {
  await page.click('.tile:has(b:text-is("EQ"))');
  assert.ok(await page.isVisible('.eq-view'));
  assert.ok(!await page.isVisible('.amp-view'));
  await page.dblclick('.mini[data-param="green.on"]');
  await until('Green Scream acceso', () => value('green.on'));
  assert.equal(await note(), 'edited');
});

test('una manopola cambia il suono', async () => {
  await page.click('.tile:has(b:text-is("Amp"))');
  await page.focus('.dial[data-param="amp.gain"]');
  await page.keyboard.press('End');
  await until('Gain a 10', async () => await value('amp.gain') === 10);
});

test('il disegno di un effetto segue le sue manopole', async () => {
  await page.click('.tile:has(b:text-is("Effects"))');
  for (const id of ['chorus.rate', 'chorus.depth', 'delay.time', 'delay.repeats', 'delay.mix', 'reverb.decay', 'reverb.mix']) {
    const drawn = () => page.evaluate((i) => document.querySelector(`.dial[data-param="${i}"]`).closest('.pedal').querySelector('.art svg').innerHTML, id);
    const old = await drawn();
    await page.focus(`.dial[data-param="${id}"]`);
    await page.keyboard.press('End');
    await until(`disegno nuovo per ${id}`, async () => await drawn() !== old);
  }
  await page.click('.tile:has(b:text-is("Amp"))');
});

test('il link porta la cassa insieme all\'ampli', async () => {
  await page.click('.pill:has-text("Lagoon")');
  await until('cassa di Lagoon', async () => await value('cab.model') === 'eminence');
  await page.click('.link');
  await page.click('.pill:has-text("Vulcan")');
  await until('ampli Vulcan', async () => await value('amp.model') === 'vulcan');
  assert.equal(await value('cab.model'), 'eminence');
});

test('il gate tutto a sinistra è spento, e girandolo si accende', async () => {
  await page.focus('.dial[data-param="gate.threshold"]');
  await page.keyboard.press('Home');
  await until('gate spento', async () => !await value('gate.on'));
  await page.keyboard.press('PageUp');
  // La manopola ha inerzia: arriva a -92 dopo un attimo.
  await until('gate acceso, soglia ferma', async () => await value('gate.on') && await value('gate.threshold') === -92);
});

test('un preset si salva, si esporta e si ritrova riaprendo', async () => {
  await page.click('.save');
  await page.fill('dialog input', 'Prova');
  await page.click('dialog .strong');
  await until('preset salvato', async () => await preset() === 'Prova' && await note() === '');
  const saved = await value('gate.threshold');
  await page.click('.preset');
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('.presets-menu button:text-is("Export")')]);
  assert.equal(file.suggestedFilename(), 'Prova.tale');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600); // la sessione si salva poco dopo l'ultima modifica
  await page.reload();
  await page.waitForSelector('.chain');
  assert.equal(await preset(), 'Prova');
  assert.equal(await value('gate.threshold'), saved);
  await page.click('.arrow[aria-label="Next preset"]');
  await until('dopo l\'ultimo si torna al primo', async () => await preset() === 'Default');
  await page.click('.preset');
  await page.click('.menu-remove');
  await page.click('.menu-remove');
  await until('preset eliminato', async () => await page.locator('.menu-remove').count() === 0);
  assert.equal(await preset(), 'Default');
  await page.keyboard.press('Escape');
});

test('un file con un nome già usato non sostituisce il preset di prima', async () => {
  const text = (name, gain) => JSON.stringify({ format: 'guitamp-preset', version: 1, name, params: { 'amp.gain': gain } });
  const open = async (content) => {
    await page.click('.preset');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.presets-menu button:text-is("Open a file")')]);
    // Un tipo MIME qui farebbe sparire i .tale dalla finestra su Linux.
    assert.equal(await chooser.element().getAttribute('accept'), '.tale,.guitamp');
    await chooser.setFiles({ name: 'amico.guitamp', mimeType: '', buffer: Buffer.from(content) });
  };
  await open(text('Amico', 2));
  await until('primo file aperto', async () => await preset() === 'Amico');
  await open(text('Amico', 8));
  await until('secondo file con un numero', async () => await preset() === 'Amico 2' && await value('amp.gain') === 8);
  await page.click('.arrow[aria-label="Previous preset"]');
  await until('il primo c\'è ancora', async () => await preset() === 'Amico' && await value('amp.gain') === 2);
});

test('preset e suono illeggibili non fermano l\'app e non si perdono', async () => {
  const future = JSON.stringify({ format: 'tale-preset', version: 99, name: 'Futuro' });
  await page.waitForTimeout(600); // l'ultimo salvataggio della sessione
  await page.evaluate((f) => {
    const mine = JSON.parse(localStorage.getItem('guitamp.app.presets'));
    localStorage.setItem('guitamp.app.presets', JSON.stringify([f, ...mine]));
    localStorage.setItem('guitamp.app.session', JSON.stringify({ sound: f }));
  }, future);
  await page.reload();
  await page.waitForSelector('.chain');
  await until('riparte da Default', async () => await preset() === 'Default');
  await page.click('.preset');
  for (let left = 2; left > 0; left--) {
    await page.click('.menu-remove >> nth=0');
    await page.click('.menu-remove >> nth=0');
    await until('preset eliminato', async () => await page.locator('.menu-remove').count() === left - 1);
  }
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('guitamp.app.presets'))), [future]);
});

test('una IR propria si carica e si toglie', async () => {
  await page.click('.tile:has(b:text-is("Cab"))');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.cab:has-text("Load your own IR")')]);
  await chooser.setFiles({ name: 'mia.wav', mimeType: 'audio/wav', buffer: readFileSync(new URL('assets/ir/eminence.wav', REPO)) });
  await until('IR in uso', async () => await value('cab.model') === 'user');
  await page.click('.cab:has-text("4x12")');
  await page.click('.cab-remove');
  await until('IR tolta', async () => await page.locator('.cab-remove').count() === 0);
});

test('si assegna un comando MIDI', async () => {
  // Senza controller: il messaggio arriva direttamente al motore.
  await page.evaluate(() => { window.guitamp.connectMidi = async () => {}; });
  await page.click('.link', { button: 'right' });
  await page.click('.menu-item:text-is("Assign MIDI")');
  await page.waitForSelector('.learn:not([hidden])');
  await page.evaluate(() => window.guitamp.call('midi', [0xB0, 90, 127], 0));
  await page.waitForSelector('.learn', { state: 'hidden' });
  await page.click('.link', { button: 'right' });
  await page.waitForSelector('h3:text-is("MIDI: CC 90, channel 1")');
  await page.click('.menu-item:text-is("Remove MIDI")');
});

test('acceso suona, e spegnendo tutto resta com\'è', async () => {
  await page.click('.tab:text-is("Options")');
  await page.selectOption('.audio-panel select >> nth=0', 'demo');
  await page.click('.tab:text-is("Options")');
  assert.ok(!await page.isVisible('.audio-panel'));
  await page.evaluate(() => {
    window.loudest = 0;
    window.guitamp.on('state', (s) => { if (window.guitamp.power === 'on') window.loudest = Math.max(window.loudest, s.left, s.right); });
  });
  await page.click('.power');
  await page.waitForSelector('body[data-power="on"]');
  await until('esce del suono', () => page.evaluate(() => window.loudest > 0.01));
  await page.click('.arrow[aria-label="Next preset"]');
  await until('preset cambiato da acceso', async () => await preset() === 'Clean Wave');
  await page.click('.tab:text-is("Tuner")');
  await page.waitForSelector('.tuner-view:not([hidden])');
  await page.click('.tab:text-is("Tuner")');
  await page.waitForSelector('.tuner-view', { state: 'hidden' });
  await page.click('.power');
  await page.waitForSelector('body[data-power="off"]');
  assert.equal(await preset(), 'Clean Wave');
  assert.equal(await value('amp.model'), 'lagoon');
});

test('trascinando manopole e cursori il testo attorno non si seleziona', async () => {
  const drag = async (selector, dy) => {
    const b = await page.locator(selector).first().boundingBox();
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y + dy, { steps: 8 });
    const selected = await page.evaluate(() => String(getSelection()));
    await page.mouse.up();
    assert.equal(selected, '', selector);
  };
  await page.click('.tile:has(b:text-is("EQ"))');
  await drag('.dial:visible', 180);
  await drag('.knob-name:visible', 180);
  await drag('.fader:visible', 200);
  await drag('.band > span:last-child:visible', -200);
});

test('la lingua si cambia nelle opzioni, e il suono resta', async () => {
  await page.click('.arrow[aria-label="Next preset"]');
  await until('un altro preset', async () => await preset() === 'Clean Dawn');
  await page.focus('.dial[data-param="output.level"]');
  await page.keyboard.press('Home');
  await until('uscita al minimo', async () => await value('output.level') === -44);
  const change = async (from, to) => {
    await page.click(`.tab:text-is("${from}")`);
    await Promise.all([page.waitForEvent('load'), page.selectOption('.audio-panel select:has(option[value="it"])', to)]);
    await page.waitForSelector('.chain');
  };
  await change('Options', 'it');
  assert.equal(await page.getAttribute('html', 'lang'), 'it');
  assert.equal(await page.textContent('.power'), 'Accendi');
  assert.equal(await preset(), 'Clean Dawn');
  await until('ancora modificato', async () => await note() === 'modificato');
  assert.equal(await value('output.level'), -44);
  await change('Opzioni', 'en');
  assert.equal(await page.textContent('.power'), 'Turn on');
  assert.equal(await preset(), 'Clean Dawn');
});

test('nessun errore nella pagina', () => assert.deepEqual(errors, []));
