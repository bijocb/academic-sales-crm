import { createHmac } from 'node:crypto';
import { expect, request, test } from '@playwright/test';

import { BRAND_MANAGER_STATE, DEMO_PASSWORD } from './session';

test.use({ storageState: BRAND_MANAGER_STATE });

/** DEVELOPMENT sandbox telephony secret (A-055); real providers use their own signatures. */
const SANDBOX_SECRET = 'sandbox-telephony-secret-dev-only';

test('call recording: an incoming call is logged, recorded and analysed; the report shows it', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const run = Date.now().toString().slice(-8);
  const brandNumber = `+9144${run}`;
  const caller = `+9198${run}`;

  const admin = await request.newContext({ baseURL });
  const login = await admin.post('/api/v1/auth/login', {
    data: { email: 'admin@demo.local', password: DEMO_PASSWORD },
    headers: { 'x-crm-client': 'web' },
  });
  const auth = { Authorization: `Bearer ${(await login.json()).accessToken}` };
  const brands = (await (await admin.get('/api/v1/brands', { headers: auth })).json()) as Array<{
    id: string;
    name: string;
  }>;
  const brand = brands.find((b) => /India/.test(b.name))!;
  const settings = `/api/v1/telephony-settings?brandId=${brand.id}`;
  const on = await admin.patch(settings, {
    headers: auth,
    data: { recordingEnabled: true, analysisEnabled: true, inboundNumbers: [brandNumber] },
  });
  expect(on.ok()).toBeTruthy();

  try {
    const raw = JSON.stringify({
      event: 'call.ended',
      callId: `e2e-${run}`,
      clientRef: null,
      direction: 'IN',
      customerPhone: caller,
      businessNumber: brandNumber,
      agentPhone: null,
      startedAt: new Date(Date.now() - 300_000).toISOString(),
      durationSec: 240,
      status: 'ANSWERED',
      recordingUrl: 'sandbox://sample',
      consentAnnounced: true,
    });
    const hook = await admin.post('/api/v1/webhooks/telephony/sandbox-telephony', {
      headers: {
        'content-type': 'application/json',
        'x-sandbox-signature': createHmac('sha256', SANDBOX_SECRET).update(raw).digest('hex'),
      },
      data: raw,
    });
    expect(await hook.json()).toEqual({ accepted: true });

    // The background worker logs the call (new lead for an unknown caller), stores and analyses it.
    let leadId = '';
    await expect(async () => {
      const r = await admin.get(`/api/v1/leads?q=${encodeURIComponent(caller.slice(-8))}`, {
        headers: auth,
      });
      const items = ((await r.json()) as { items: Array<{ id: string }> }).items;
      expect(items.length).toBe(1);
      leadId = items[0].id;
    }).toPass({ timeout: 60_000 });
    await page.goto(`/leads/${leadId}`);
    await expect(
      page.getByRole('heading', { name: new RegExp(`Caller \\${caller}`) }),
    ).toBeVisible();
    const calls = page.getByRole('region', { name: 'Recorded calls' });
    await expect(async () => {
      await page.reload();
      await expect(calls.getByText(/Call quality \d+\/100/)).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 60_000 });
    await expect(calls.getByText(/\[SANDBOX\] Student asked about/)).toBeVisible();
    await expect(calls.locator('audio')).toHaveAttribute('src', /\/api\/v1\/calls\/.+\/recording/);
    await expect(calls.getByRole('form', { name: 'Apply AI suggestions' })).toBeVisible();

    await page.goto('/reports/call-quality');
    await expect(page.getByRole('region', { name: 'Call quality totals' })).toContainText(
      'Analysed calls',
    );
  } finally {
    await admin.patch(settings, {
      headers: auth,
      data: { recordingEnabled: false, analysisEnabled: false, inboundNumbers: [] },
    });
    await admin.dispose();
  }
});
