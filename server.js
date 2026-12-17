'use strict';

const path = require('path');
const fs = require('fs');

const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    process.env[m[1]] = v;
  }
}

const express = require('express');
const { MongoClient } = require('mongodb');

function env(nombre, defecto) {
  const raw = (process.env[nombre] || '').trim().replace(/^["']|["']$/g, '').trim();
  return raw || defecto;
}

const PORT = parseInt(env('PORT', '8000'), 10) || 8000;
const MONGODB_URI = env('MONGODB_URI', '');
const MONGODB_DB = env('MONGODB_DB', 'canto_pro');
const COL_MED = env('MONGODB_COLLECTION_MEDICIONES', 'mediciones');
const COL_PRAC = env('MONGODB_COLLECTION_PRACTICAS', 'practicas');
const ROOT = __dirname;
const CURSO_DIR = path.join(ROOT, 'Curso');
const AUDIO_DIR = path.join(ROOT, 'audio', 'piano');
const INDEX_FILE = path.join(ROOT, 'index.html');

let client = null;
let db = null;
let conectando = false;
let ultimoError = '';

function clasificarError(e) {
  const m = String((e && e.message) || e || '');
  if (/authentication failed|bad auth|SCRAM|auth failed/i.test(m)) return 'auth';
  if (/ENOTFOUND|getaddrinfo|DNS/i.test(m)) return 'dns';
  if (/IP|whitelist|not authorized|ETIMEDOUT|timed out|Server selection|ECONNREFUSED/i.test(m)) return 'network';
  if (/Invalid scheme|MongoParseError|URI/i.test(m)) return 'uri';
  if (/SSL|TLS|certificate/i.test(m)) return 'tls';
  return 'unknown';
}

async function initMongo() {
  if (!MONGODB_URI || db || conectando) return;
  conectando = true;
  try {
    client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 8000, maxPoolSize: 10 });
    await client.connect();
    const d = client.db(MONGODB_DB);
    await d.command({ ping: 1 });
    await Promise.all([
      d.collection(COL_MED).createIndex({ id_cliente: 1 }, { unique: true, name: 'uniq_id_cliente' }),
      d.collection(COL_MED).createIndex({ creado_en: 1 }, { name: 'creado_en_1' }),
      d.collection(COL_PRAC).createIndex({ id_cliente: 1 }, { unique: true, name: 'uniq_id_cliente' }),
      d.collection(COL_PRAC).createIndex({ creado_en: 1 }, { name: 'creado_en_1' }),
    ]);
    db = d;
    ultimoError = '';
    console.log('[mongo] conectado a la base', MONGODB_DB);
  } catch (e) {
    ultimoError = String((e && e.message) || e || 'error');
    console.error('[mongo] error de conexión (' + clasificarError(e) + '):', ultimoError);
    try { if (client) await client.close(); } catch (_) {}
    client = null;
    setTimeout(initMongo, 15000).unref();
  } finally {
    conectando = false;
  }
}

const ID_RE = /^[A-Za-z0-9._:-]{1,96}$/;
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

function texto(v, max) {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
}
function num(v, min, max) {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null;
}
function entero(v, min, max) {
  const n = num(v, min, max);
  return n !== null && Number.isInteger(n) ? n : null;
}
function fechaISO(v) {
  if (typeof v !== 'string') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function parseMedicion(body) {
  if (!body || typeof body !== 'object') return { error: 'Cuerpo inválido' };
  const id_cliente = texto(body.id_cliente, 96);
  if (!id_cliente || !ID_RE.test(id_cliente)) return { error: 'id_cliente inválido' };
  const nota_min = entero(body.nota_min, 12, 108);
  const nota_max = entero(body.nota_max, 12, 108);
  const hz_min = num(body.hz_min, 10, 5000);
  const hz_max = num(body.hz_max, 10, 5000);
  if ([nota_min, nota_max, hz_min, hz_max].some((v) => v === null)) return { error: 'Campos numéricos inválidos' };
  if (nota_min > nota_max) return { error: 'nota_min no puede ser mayor que nota_max' };
  if (hz_min > hz_max) return { error: 'hz_min no puede ser mayor que hz_max' };
  const fecha_test = texto(body.fecha_test, 10);
  if (!fecha_test || !FECHA_RE.test(fecha_test)) return { error: 'fecha_test inválida' };
  const metodo = texto(body.metodo, 60) || 'desconocido';
  const creado_en = fechaISO(body.creado_en) || new Date().toISOString();
  return { doc: { id_cliente, nota_min, nota_max, hz_min, hz_max, fecha_test, metodo, creado_en } };
}

function parsePractica(body) {
  if (!body || typeof body !== 'object') return { error: 'Cuerpo inválido' };
  const id_cliente = texto(body.id_cliente, 96);
  if (!id_cliente || !ID_RE.test(id_cliente)) return { error: 'id_cliente inválido' };
  const fecha = texto(body.fecha, 10);
  if (!fecha || !FECHA_RE.test(fecha)) return { error: 'fecha inválida' };
  const nota_objetivo = texto(body.nota_objetivo, 8);
  if (!nota_objetivo) return { error: 'nota_objetivo inválida' };
  const midi = entero(body.midi, 12, 108);
  const segundos = num(body.segundos, 1, 300);
  const muestras = entero(body.muestras, 1, 200000);
  const pct_25 = num(body.pct_25, 0, 100);
  const pct_50 = num(body.pct_50, 0, 100);
  const pct_fuera = num(body.pct_fuera, 0, 100);
  const desvio_medio = num(body.desvio_medio, -6000, 6000);
  const sostenido_s = num(body.sostenido_s, 0, 300);
  if ([midi, segundos, muestras, pct_25, pct_50, pct_fuera, desvio_medio, sostenido_s].some((v) => v === null)) {
    return { error: 'Campos numéricos inválidos' };
  }
  const creado_en = fechaISO(body.creado_en) || new Date().toISOString();
  return { doc: { id_cliente, fecha, nota_objetivo, midi, segundos, muestras, pct_25, pct_50, pct_fuera, desvio_medio, sostenido_s, creado_en } };
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('Permissions-Policy', 'microphone=(self)');
  next();
});

app.use(express.json({ limit: '64kb', type: 'application/json' }));

const hits = new Map();
const limpiar = setInterval(() => hits.clear(), 60000);
limpiar.unref();
function rateLimit(req, res, next) {
  const ip = req.ip || 'desconocida';
  const n = (hits.get(ip) || 0) + 1;
  hits.set(ip, n);
  if (n > 120) return res.status(429).json({ error: 'Demasiadas solicitudes, probá más tarde.' });
  next();
}
function requireDb(req, res, next) {
  if (!db) return res.status(503).json({ error: 'MongoDB no configurado o sin conexión.' });
  next();
}

app.get('/api/health', (req, res) => {
  let mongoError = null;
  if (!db) mongoError = !MONGODB_URI ? 'no-configurada' : !ultimoError ? 'conectando' : clasificarError(ultimoError);
  res.json({ ok: true, mongo: !!db, db: db ? MONGODB_DB : null, mongoError });
});

app.get('/api/mediciones', rateLimit, requireDb, async (req, res) => {
  try {
    const items = await db.collection(COL_MED)
      .find({}, { projection: { _id: 0 } })
      .sort({ creado_en: 1 })
      .limit(5000)
      .toArray();
    res.json({ items });
  } catch (e) {
    console.error('[mongo] GET mediciones:', e && e.message ? e.message : e);
    res.status(500).json({ error: 'Error al leer mediciones.' });
  }
});

app.post('/api/mediciones', rateLimit, requireDb, async (req, res) => {
  const parsed = parseMedicion(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  try {
    await db.collection(COL_MED).insertOne({ ...parsed.doc });
    res.status(201).json({ ok: true, item: parsed.doc });
  } catch (e) {
    if (e && e.code === 11000) return res.status(200).json({ ok: true, duplicado: true, item: parsed.doc });
    console.error('[mongo] POST mediciones:', e && e.message ? e.message : e);
    res.status(500).json({ error: 'Error al guardar medición.' });
  }
});

app.get('/api/practicas', rateLimit, requireDb, async (req, res) => {
  try {
    const items = await db.collection(COL_PRAC)
      .find({}, { projection: { _id: 0 } })
      .sort({ creado_en: 1 })
      .limit(5000)
      .toArray();
    res.json({ items });
  } catch (e) {
    console.error('[mongo] GET practicas:', e && e.message ? e.message : e);
    res.status(500).json({ error: 'Error al leer prácticas.' });
  }
});

app.post('/api/practicas', rateLimit, requireDb, async (req, res) => {
  const parsed = parsePractica(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  try {
    await db.collection(COL_PRAC).insertOne({ ...parsed.doc });
    res.status(201).json({ ok: true, item: parsed.doc });
  } catch (e) {
    if (e && e.code === 11000) return res.status(200).json({ ok: true, duplicado: true, item: parsed.doc });
    console.error('[mongo] POST practicas:', e && e.message ? e.message : e);
    res.status(500).json({ error: 'Error al guardar práctica.' });
  }
});

app.get(['/', '/index.html'], (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(INDEX_FILE);
});

app.get('/Curso/:file', (req, res) => {
  const file = req.params.file;
  if (!/^[A-Za-z0-9._ -]+\.pdf$/.test(file)) return res.status(404).type('text/plain').send('No encontrado');
  const full = path.join(CURSO_DIR, file);
  if (path.dirname(full) !== CURSO_DIR || !fs.existsSync(full)) return res.status(404).type('text/plain').send('No encontrado');
  res.sendFile(full);
});

app.get('/audio/piano/:file', (req, res) => {
  const file = req.params.file;
  if (!/^[A-Za-z0-9._-]+\.(mp3|txt)$/.test(file)) return res.status(404).type('text/plain').send('No encontrado');
  const full = path.join(AUDIO_DIR, file);
  if (path.dirname(full) !== AUDIO_DIR || !fs.existsSync(full)) return res.status(404).type('text/plain').send('No encontrado');
  res.set('Cache-Control', 'public, max-age=86400');
  res.sendFile(full);
});

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'No encontrado' });
  res.status(404).type('text/plain').send('No encontrado');
});

app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Cuerpo demasiado grande.' });
  if (err instanceof SyntaxError) return res.status(400).json({ error: 'JSON inválido.' });
  console.error('[server] error:', err && err.message ? err.message : err);
  res.status(500).json({ error: 'Error interno.' });
});

const server = app.listen(PORT, () => {
  console.log(`Canto PRO escuchando en http://localhost:${PORT}`);
});

if (MONGODB_URI) {
  initMongo();
} else {
  console.warn('[mongo] MONGODB_URI no configurada: la app funciona con historial local.');
}

async function shutdown() {
  server.close();
  try { if (client) await client.close(); } catch (_) {}
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
