import { createHmac } from 'node:crypto';
import { expect, request, test } from '@playwright/test';

import { BRAND_MANAGER_STATE, DEMO_PASSWORD } from './session';

// Signed in once as the demo brand manager (auth.setup.ts).
test.use({ storageState: BRAND_MANAGER_STATE });

/** DEVELOPMENT sandbox secret (A-047); the real one exists only in production settings. */
const SANDBOX_SECRET = 'sandbox-meta-app-secret-dev-only';

test('chat leads: a WhatsApp greeting waits in Messages; staff convert it to a lead', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const run = Date.now().toString().slice(-8);
  const phoneNumberId = `9${run}1`;
  const from = `9198${run}`;

  // Set-up as the organization admin: connect a sandbox WhatsApp number for the India brand.
  const admin = await request.newContext({ baseURL });
  const login = await admin.post('/api/v1/auth/login', {
    data: { email: 'admin@demo.local', password: DEMO_PASSWORD },
    headers: { 'x-crm-client': 'web' },
  });
  expect(login.ok()).toBeTruthy();
  const { accessToken } = await login.json();
  const auth = { Authorization: `Bearer ${accessToken}` };
  const brands = (await (await admin.get('/api/v1/brands', { headers: auth })).json()) as Array<{
    id: string;
    name: string;
  }>;
  const brand = brands.find((b) => /India/.test(b.name))!;
  const sources = (await (
    await admin.get(`/api/v1/lead-sources?brandId=${brand.id}`, { headers: auth })
  ).json()) as Array<{ id: string; channel: string }>;
  const created = await admin.post('/api/v1/messaging-channels', {
    headers: auth,
    data: {
      brandId: brand.id,
      sourceId: sources.find((s) => s.channel === 'WHATSAPP')!.id,
      kind: 'WHATSAPP',
      externalId: phoneNumberId,
      wabaId: `8${run}2`,
      displayName: `E2E WhatsApp ${run}`,
      accessToken: 'sandbox-page-token',
    },
  });
  expect(created.status()).toBe(201);

  // Meta sends the message (signed webhook).
  const raw = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: `8${run}2`,
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: phoneNumberId },
              contacts: [{ wa_id: from, profile: { name: `E2E Chat ${run}` } }],
              messages: [
                {
                  from,
                  id: `wamid.e2e.${run}`,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: 'hello there' },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  const hook = await admin.post('/api/v1/webhooks/meta', {
    headers: {
      'content-type': 'application/json',
      'x-hub-signature-256': `sha256=${createHmac('sha256', SANDBOX_SECRET).update(raw).digest('hex')}`,
    },
    data: raw,
  });
  expect(hook.ok()).toBeTruthy();
  await admin.dispose();

  // The background worker stores it; a greeting is not an enquiry, so it waits in the inbox.
  await page.goto('/');
  await page.getByRole('link', { name: 'Messages' }).click();
  await expect(page.getByRole('heading', { name: 'Messages' })).toBeVisible();
  const chat = page.getByRole('button', { name: new RegExp(`E2E Chat ${run}`) });
  await expect(async () => {
    await page.reload();
    await expect(chat).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 45_000 });
  await chat.click();
  await expect(page.getByRole('list', { name: 'Messages' })).toContainText('hello there');
  await expect(page.getByLabel('Reply on WhatsApp')).toBeEnabled();

  await page.getByRole('button', { name: 'Convert to lead' }).click();
  const form = page.getByRole('form', { name: 'Convert to lead' });
  await expect(form.getByLabel('Name')).toHaveValue(`E2E Chat ${run}`);
  await form.getByRole('button', { name: 'Create lead' }).click();
  await expect(chat).toHaveCount(0);

  await page.getByRole('button', { name: 'Became leads' }).click();
  await page.getByRole('button', { name: new RegExp(`E2E Chat ${run}`) }).click();
  await page.getByRole('link', { name: 'Open lead' }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`E2E Chat ${run}`) })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Chats' })).toContainText('hello there');
});
