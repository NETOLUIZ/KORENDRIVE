import express from 'express';
import { requireDriver, requireApprovedDriver } from '../middleware/auth.js';
import { withDbContext } from '../middleware/dbContext.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { applyCompletedRideStats, TZ } from '../utils/driverStats.js';

const router = express.Router();

// Listar tarifas e histórico de corridas do motorista autenticado
router.get('/', requireDriver, requireApprovedDriver, withDbContext, asyncHandler(async (req, res) => {
  const { rows: rateRows } = await req.db.query('SELECT * FROM driver_rates WHERE driver_id = $1', [req.driver.id]);
  const rates = rateRows[0] || { base_fare: 6.50, km_rate: 2.75, minute_rate: 0.45, min_fare: 15.00, pix_key: '' };

  const { rows: rides } = await req.db.query(
    'SELECT * FROM rides WHERE driver_id = $1 ORDER BY id DESC',
    [req.driver.id]
  );

  res.json({ rates, rides });
}));

// Atualizar tarifas particulares
router.put('/rates', requireDriver, requireApprovedDriver, withDbContext, asyncHandler(async (req, res) => {
  const { base_fare, km_rate, minute_rate, min_fare, pix_key } = req.body;

  if (req.driver.can_edit_rates === false) {
    return res.status(403).json({ error: 'Edição de tarifas bloqueada pelo administrador. Peça liberação ao seu admin.' });
  }

  const { rows: existing } = await req.db.query('SELECT id FROM driver_rates WHERE driver_id = $1', [req.driver.id]);

  let rates;
  if (existing[0]) {
    const { rows } = await req.db.query(`
      UPDATE driver_rates SET base_fare = $1, km_rate = $2, minute_rate = $3, min_fare = $4, pix_key = $5
      WHERE driver_id = $6
      RETURNING *
    `, [parseFloat(base_fare), parseFloat(km_rate), parseFloat(minute_rate), parseFloat(min_fare), pix_key || '', req.driver.id]);
    rates = rows[0];
  } else {
    const { rows } = await req.db.query(`
      INSERT INTO driver_rates (driver_id, base_fare, km_rate, minute_rate, min_fare, pix_key)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `, [req.driver.id, parseFloat(base_fare), parseFloat(km_rate), parseFloat(minute_rate), parseFloat(min_fare), pix_key || '']);
    rates = rows[0];
  }

  res.json({ success: true, rates });
}));

// Resumo de corridas dos últimos 7 dias (alimenta o Cockpit) — só conta
// corrida concluída de verdade; 'requested'/'accepted'/'in_progress' ainda
// não aconteceram, não podem inflar o faturamento da semana.
router.get('/week-summary', requireDriver, requireApprovedDriver, withDbContext, asyncHandler(async (req, res) => {
  const { rows } = await req.db.query(`
    SELECT COUNT(*) as count, COALESCE(SUM(fare), 0) as total
    FROM rides
    WHERE driver_id = $1 AND status = 'completed' AND created_at >= now() - INTERVAL '7 days'
  `, [req.driver.id]);

  res.json({ count: Number(rows[0].count), total: Number(rows[0].total) });
}));

// Histórico de corridas com filtro de datas (dias no fuso de Fortaleza, inclusive nas duas pontas).
// ?from=AAAA-MM-DD&to=AAAA-MM-DD&status=completed|cancelled|all&limit=30&offset=0
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (v) => DAY.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().startsWith(v);

router.get('/history', requireDriver, requireApprovedDriver, withDbContext, asyncHandler(async (req, res) => {
  const { rows: todayRows } = await req.db.query('SELECT (now() AT TIME ZONE $1)::date::text AS today', [TZ]);
  const today = todayRows[0].today;
  const to = req.query.to ?? today;
  const from = req.query.from ?? (await req.db.query("SELECT ($1::date - 6)::text AS d", [to])).rows[0].d;

  if (!validDay(from) || !validDay(to)) return res.status(400).json({ error: 'Datas inválidas. Use o formato AAAA-MM-DD.' });
  if (from > to) return res.status(400).json({ error: 'A data inicial não pode ser depois da final.' });
  const spanDays = (Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000;
  if (spanDays > 366) return res.status(400).json({ error: 'Escolha um período de até 1 ano.' });

  const status = ['completed', 'cancelled', 'all'].includes(req.query.status) ? req.query.status : 'completed';
  const statuses = status === 'all' ? ['completed', 'cancelled'] : [status];
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);

  // Corrida concluída conta no dia em que terminou; cancelada, no dia em que foi pedida.
  const base = `
    FROM rides
    WHERE driver_id = $1 AND status IN ('completed', 'cancelled')
      AND (COALESCE(completed_at, created_at) AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date`;
  const params = [req.driver.id, TZ, from, to];

  const [{ rows: summaryRows }, { rows: days }, { rows: items }, { rows: totalRows }] = await Promise.all([
    req.db.query(`
      SELECT COUNT(*) FILTER (WHERE status = 'completed') AS rides,
             COALESCE(SUM(fare) FILTER (WHERE status = 'completed'), 0) AS earnings,
             COALESCE(SUM(distance_km) FILTER (WHERE status = 'completed'), 0) AS km,
             COALESCE(SUM(duration_min) FILTER (WHERE status = 'completed'), 0) AS minutes,
             COUNT(*) FILTER (WHERE status = 'cancelled') AS cancelled ${base}`, params),
    req.db.query(`
      SELECT to_char((COALESCE(completed_at, created_at) AT TIME ZONE $2)::date, 'YYYY-MM-DD') AS day,
             COUNT(*) FILTER (WHERE status = 'completed') AS rides,
             COALESCE(SUM(fare) FILTER (WHERE status = 'completed'), 0) AS earnings,
             COUNT(*) FILTER (WHERE status = 'cancelled') AS cancelled ${base}
      GROUP BY 1 ORDER BY 1 DESC`, params),
    req.db.query(`
      SELECT id, passenger_name, passenger_phone, origin, destination, distance_km, duration_min, fare, status, notes,
             COALESCE(completed_at, created_at) AS event_at,
             to_char((COALESCE(completed_at, created_at) AT TIME ZONE $2)::date, 'YYYY-MM-DD') AS day
      ${base} AND status = ANY($5)
      ORDER BY COALESCE(completed_at, created_at) DESC, id DESC
      LIMIT $6 OFFSET $7`, [...params, statuses, limit, offset]),
    req.db.query(`SELECT COUNT(*) AS total ${base} AND status = ANY($5)`, [...params, statuses]),
  ]);

  const s = summaryRows[0];
  const rides = Number(s.rides);
  const total = Number(totalRows[0].total);
  res.json({
    range: { from, to },
    summary: {
      rides,
      earnings: Number(s.earnings),
      km: Math.round(Number(s.km) * 10) / 10,
      minutes: Number(s.minutes),
      average_fare: rides ? Math.round((Number(s.earnings) / rides) * 100) / 100 : 0,
      cancelled: Number(s.cancelled)
    },
    days: days.map((d) => ({ day: d.day, rides: Number(d.rides), earnings: Number(d.earnings), cancelled: Number(d.cancelled) })),
    items,
    total,
    hasMore: offset + items.length < total
  });
}));

// Pedidos de corrida pendentes (vindos do Link Direto) — payload leve pro
// polling do Cockpit, sem buscar tarifas junto.
router.get('/pending', requireDriver, requireApprovedDriver, withDbContext, asyncHandler(async (req, res) => {
  const { rows } = await req.db.query(`
    SELECT * FROM rides
    WHERE driver_id = $1 AND status IN ('requested', 'accepted', 'in_progress')
    ORDER BY created_at ASC
  `, [req.driver.id]);

  res.json({ rides: rows });
}));

// Transições do ciclo de vida do pedido — cada uma só avança a partir do
// status esperado (a cláusula AND status=... na WHERE evita corrida dupla
// de clique ou uma transição fora de ordem passar batido).
router.patch('/:id/accept', requireDriver, requireApprovedDriver, withDbContext, asyncHandler(async (req, res) => {
  const { rows } = await req.db.query(`
    UPDATE rides SET status = 'accepted', accepted_at = now()
    WHERE id = $1 AND driver_id = $2 AND status = 'requested'
    RETURNING *
  `, [req.params.id, req.driver.id]);

  if (!rows[0]) return res.status(404).json({ error: 'Pedido não encontrado ou já avaliado.' });
  res.json({ success: true, ride: rows[0] });
}));

router.patch('/:id/start', requireDriver, requireApprovedDriver, withDbContext, asyncHandler(async (req, res) => {
  const { rows } = await req.db.query(`
    UPDATE rides SET status = 'in_progress', started_at = now()
    WHERE id = $1 AND driver_id = $2 AND status = 'accepted'
    RETURNING *
  `, [req.params.id, req.driver.id]);

  if (!rows[0]) return res.status(404).json({ error: 'Corrida não encontrada ou em outro status.' });
  res.json({ success: true, ride: rows[0] });
}));

router.patch('/:id/location', requireDriver, requireApprovedDriver, withDbContext, asyncHandler(async (req, res) => {
  const { latitude, longitude } = req.body;
  if (!Number.isFinite(Number(latitude)) || !Number.isFinite(Number(longitude)) || Math.abs(Number(latitude)) > 90 || Math.abs(Number(longitude)) > 180) return res.status(400).json({ error: 'Localização inválida.' });
  const { rows } = await req.db.query(`UPDATE rides SET driver_lat=$1, driver_lng=$2, driver_location_at=now()
    WHERE id=$3 AND driver_id=$4 AND status IN ('accepted','in_progress') RETURNING *`, [Number(latitude), Number(longitude), req.params.id, req.driver.id]);
  if (!rows[0]) return res.status(404).json({ error: 'Corrida não encontrada ou inativa.' });
  res.json({ success: true });
}));

router.patch('/:id/complete', requireDriver, requireApprovedDriver, withDbContext, asyncHandler(async (req, res) => {
  const { rows } = await req.db.query(`
    UPDATE rides SET status = 'completed', completed_at = now()
    WHERE id = $1 AND driver_id = $2 AND status = 'in_progress'
    RETURNING *
  `, [req.params.id, req.driver.id]);

  if (!rows[0]) return res.status(404).json({ error: 'Corrida não encontrada ou em outro status.' });

  const ride = rows[0];
  await applyCompletedRideStats(req.db, req.driver.id, Number(ride.fare), Number(ride.distance_km));

  res.json({ success: true, ride });
}));

router.patch('/:id/cancel', requireDriver, requireApprovedDriver, withDbContext, asyncHandler(async (req, res) => {
  const { rows } = await req.db.query(`
    UPDATE rides SET status = 'cancelled'
    WHERE id = $1 AND driver_id = $2 AND status IN ('requested', 'accepted', 'in_progress')
    RETURNING *
  `, [req.params.id, req.driver.id]);

  if (!rows[0]) return res.status(404).json({ error: 'Corrida não encontrada ou já finalizada.' });
  res.json({ success: true, ride: rows[0] });
}));

// Registrar uma corrida realizada
router.post('/', requireDriver, requireApprovedDriver, withDbContext, asyncHandler(async (req, res) => {
  const { passenger_name, passenger_phone, origin, destination, distance_km, duration_min, fare, notes } = req.body;

  if (!passenger_name || !origin || !destination || !fare) {
    return res.status(400).json({ error: 'Passageiro, origem, destino e valor são obrigatórios' });
  }

  const now = new Date();
  const formattedDate = `Hoje, ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  const parsedFare = parseFloat(fare);
  const parsedDistance = parseFloat(distance_km) || 0;

  const { rows } = await req.db.query(`
    INSERT INTO rides (driver_id, passenger_name, passenger_phone, origin, destination, distance_km, duration_min, fare, status, date_time, notes, completed_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'completed', $9, $10, now())
    RETURNING *
  `, [
    req.driver.id, passenger_name, passenger_phone || '', origin, destination,
    parsedDistance, parseInt(duration_min) || 0, parsedFare, formattedDate, notes || ''
  ]);

  await applyCompletedRideStats(req.db, req.driver.id, parsedFare, parsedDistance);

  res.json({ success: true, ride: rows[0] });
}));

// Simular estimativa de corrida particular
router.post('/simulate', requireDriver, requireApprovedDriver, withDbContext, asyncHandler(async (req, res) => {
  const { distance_km, duration_min } = req.body;

  const { rows: rateRows } = await req.db.query('SELECT * FROM driver_rates WHERE driver_id = $1', [req.driver.id]);
  const rates = rateRows[0] || { base_fare: 6.50, km_rate: 2.75, minute_rate: 0.45, min_fare: 15.00 };

  const km = parseFloat(distance_km) || 0;
  const min = parseInt(duration_min) || 0;

  let calculated = Number(rates.base_fare) + (km * Number(rates.km_rate)) + (min * Number(rates.minute_rate));
  if (calculated < Number(rates.min_fare)) {
    calculated = Number(rates.min_fare);
  }

  res.json({
    distance_km: km,
    duration_min: min,
    estimated_fare: parseFloat(calculated.toFixed(2)),
    rates
  });
}));

export default router;
