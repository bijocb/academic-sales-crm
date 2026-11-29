import { DEFAULT_CHAT_KEYWORDS } from '@crm/contracts';
import { qualify } from './qualify';
import { parseChatEvents } from './webhook';

const courses = [
  { id: 'c1', name: 'Data Science', code: 'DS' },
  { id: 'c2', name: 'Data Science Advanced', code: 'DSA' },
  { id: 'c3', name: 'Digital Marketing', code: 'DM' },
];
const q = (texts: string[], fromAd = false) =>
  qualify({ texts, keywords: [...DEFAULT_CHAT_KEYWORDS], courses, fromAd });

describe('chat qualification rules (A-054)', () => {
  it('greetings alone stay in the inbox', () => {
    expect(q(['Hi', 'hello 👋']).qualified).toBe(false);
  });

  it('a keyword qualifies (whole words, any case)', () => {
    const r = q(['Hi', 'What are the FEES?']);
    expect(r).toMatchObject({ qualified: true, courseId: null });
    expect(r.reasons).toEqual(['keywords: fees']);
    expect(q(['coffee please']).qualified).toBe(false); // "fee" inside another word
  });

  it('a course name or code qualifies and sets the course (longest name wins)', () => {
    expect(q(['Interested in data science advanced batch']).courseId).toBe('c2');
    expect(q(['DM course details?'])).toMatchObject({ qualified: true, courseId: 'c3' });
    expect(q(['Is Data Science online?'])).toMatchObject({
      qualified: true,
      courseName: 'Data Science',
    });
  });

  it('a chat from an ad qualifies; STOP never does', () => {
    expect(q(['hi'], true)).toMatchObject({ qualified: true, reasons: ['came from an ad'] });
    expect(q(['STOP']).qualified).toBe(false);
  });
});

describe('Meta chat webhook parsing (A-054)', () => {
  it('WhatsApp: text, contact name, ad referral; statuses and reactions are ignored', () => {
    const ev = parseChatEvents({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: '1234567890' },
                contacts: [{ wa_id: '919812345678', profile: { name: 'Riya' } }],
                messages: [
                  {
                    from: '919812345678',
                    id: 'wamid.A',
                    timestamp: '1795900000',
                    type: 'text',
                    text: { body: 'Fees for DS?' },
                    referral: { source_type: 'ad', source_id: '555', headline: 'Join now' },
                  },
                  {
                    from: '919812345678',
                    id: 'wamid.B',
                    timestamp: '1795900001',
                    type: 'image',
                    image: {},
                  },
                  {
                    from: '919812345678',
                    id: 'wamid.C',
                    timestamp: '1795900002',
                    type: 'reaction',
                  },
                ],
                statuses: [{ id: 'wamid.X', status: 'read' }],
              },
            },
          ],
        },
      ],
    });
    expect(ev).toHaveLength(2);
    expect(ev[0]).toEqual({
      kind: 'WHATSAPP',
      channelExternalId: '1234567890',
      contactId: '919812345678',
      contactName: 'Riya',
      messageId: 'wamid.A',
      type: 'text',
      text: 'Fees for DS?',
      at: new Date(1795900000 * 1000).toISOString(),
      referral: { source_type: 'ad', source_id: '555', headline: 'Join now' },
    });
    expect(ev[1]).toMatchObject({ type: 'image', text: '[image]' });
  });

  it('Messenger and Instagram: echoes are left out', () => {
    const msg = (object: string, isEcho = false) => ({
      object,
      entry: [
        {
          id: '777',
          messaging: [
            {
              sender: { id: '4242' },
              recipient: { id: '777' },
              timestamp: 1795900000000,
              message: {
                mid: `m.${object}.${isEcho}`,
                text: 'Admission open?',
                ...(isEcho ? { is_echo: true } : {}),
              },
            },
          ],
        },
      ],
    });
    expect(parseChatEvents(msg('page'))[0]).toMatchObject({
      kind: 'MESSENGER',
      channelExternalId: '777',
      contactId: '4242',
      text: 'Admission open?',
    });
    expect(parseChatEvents(msg('instagram'))[0].kind).toBe('INSTAGRAM');
    expect(parseChatEvents(msg('page', true))).toEqual([]);
    expect(
      parseChatEvents({ object: 'page', entry: [{ changes: [{ field: 'leadgen' }] }] }),
    ).toEqual([]);
    expect(parseChatEvents('nonsense')).toEqual([]);
  });
});
