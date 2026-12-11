import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('..', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');

test('drivers table stores the Link Direto theme colors, validated as #RRGGBB', async () => {
  const schema = await read('server/schema.sql');
  assert.match(schema, /ADD COLUMN IF NOT EXISTS theme_primary_color TEXT/);
  assert.match(schema, /ADD COLUMN IF NOT EXISTS theme_background_color TEXT/);
  assert.match(schema, /ADD COLUMN IF NOT EXISTS theme_surface_color TEXT/);
  assert.match(schema, /drivers_theme_colors_check/);
});

test('public driver endpoint exposes only the theme colors, and super admin can edit them', async () => {
  const pub = await read('server/routes/public.js');
  const sa = await read('server/routes/superadmin.js');
  assert.match(pub, /theme: \{ primary: driver\.theme_primary_color, background: driver\.theme_background_color, surface: driver\.theme_surface_color \}/);
  assert.match(sa, /router\.patch\('\/drivers\/:id\/theme', requireSuperAdmin/);
  assert.match(sa, /\^#\[0-9A-Fa-f\]\{6\}\$/);
});

test('booking page reads brand and background colors from CSS variables set by booking.js', async () => {
  const html = await read('public/booking.html');
  const js = await read('public/js/booking.js');
  assert.match(html, /DEFAULT: 'rgb\(var\(--brand-rgb\) \/ <alpha-value>\)'/);
  assert.match(html, /--booking-bg: #F9F8EF/);
  assert.match(js, /applyTheme\(data\.theme\)/);
  assert.match(js, /setProperty\('--brand-on'/);
});

test('super admin has a 60/30/10 palette editor with presets and live preview', async () => {
  const html = await read('public/superadmin.html');
  const js = await read('public/js/superadmin.js');
  const api = await read('public/js/superadmin-api.js');
  assert.match(html, /id="modal-driver-theme"/);
  assert.match(html, /id="driver-theme-preview"/);
  assert.match(js, /window\.openDriverThemeModal = openDriverThemeModal/);
  assert.match(js, /Cores do link/);
  assert.match(js, /THEME_PRESETS/);
  assert.match(html, /id="driver-theme-background"[\s\S]*60%[\s\S]*id="driver-theme-surface"[\s\S]*30%[\s\S]*id="driver-theme-primary"[\s\S]*10%/);
  assert.match(api, /\/drivers\/\$\{driverId\}\/theme/);
});
