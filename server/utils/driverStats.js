// Fuso do "dia" do motorista. O banco roda em UTC; sem isso o dia virava às 21h.
export const TZ = 'America/Sao_Paulo';

// Números de "hoje" do Cockpit, calculados direto das corridas concluídas.
// Antes eram contadores gravados no motorista que só zeravam quando a próxima
// corrida do dia seguinte terminava — quem abria o app de manhã ainda via os
// valores de ontem. Calculando na leitura, a virada da meia-noite é automática.
export async function getTodayStats(db, driverId) {
  const { rows } = await db.query(`
    SELECT COALESCE(SUM(fare), 0) AS earnings,
           COUNT(*) AS rides,
           COALESCE(SUM(distance_km), 0) AS km,
           COALESCE(SUM(duration_min), 0) AS minutes
    FROM rides
    WHERE driver_id = $1 AND status = 'completed'
      AND (COALESCE(completed_at, created_at) AT TIME ZONE $2)::date = (now() AT TIME ZONE $2)::date
  `, [driverId, TZ]);
  const r = rows[0];
  const minutes = Number(r.minutes);
  return {
    today_earnings: Number(r.earnings),
    today_rides: Number(r.rides),
    km_driven: Math.round(Number(r.km) * 10) / 10,
    today_hours: `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
  };
}

// Mantido por compatibilidade: os contadores gravados no motorista não são mais
// a fonte do Cockpit (ver getTodayStats), mas continuam sendo atualizados.
export async function applyCompletedRideStats(db, driverId, fare, distanceKm) {
  await db.query(`
    UPDATE drivers SET
      today_earnings = CASE WHEN today_stats_date = CURRENT_DATE THEN today_earnings + $1 ELSE $1 END,
      today_rides = CASE WHEN today_stats_date = CURRENT_DATE THEN today_rides + 1 ELSE 1 END,
      km_driven = CASE WHEN today_stats_date = CURRENT_DATE THEN km_driven + $2 ELSE $2 END,
      today_stats_date = CURRENT_DATE
    WHERE id = $3
  `, [fare, distanceKm || 0, driverId]);
}
