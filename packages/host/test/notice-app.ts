/** The app the tests of notifications use: each button sends one, to the person pressing it or to someone else. */
import { CORE } from './helpers.ts';

export const TITLE = 'Pay the rent';
export const BODY = 'It is due on Friday. <b>Bold</b> https://example.com/pay';

/** A reminder app: `remind` notifies the person and names the `item` view; the others name a missing view, an input that does not fit, another person and someone who is not one of the people. */
export function noticeApp(): Record<string, unknown> {
  const problem = { set: 'state.problem', to: '=`${error.code} ${error.message}`' };
  const send = (operation: string, input: Record<string, unknown>): Record<string, unknown> => ({
    description: `Send a notification (${operation}).`,
    steps: [{ set: 'state.problem', to: '' }, { call: `notify.${operation}`, with: input, as: 'id', onError: [problem] }, { set: 'state.sent', to: '=state.sent + 1' }],
  });
  const button = (id: string, label: string, run: string): Record<string, unknown> => ({ control: 'core:button', id, props: { label }, on: { press: { run } } });
  return {
    oad: '0.2',
    id: 'com.example.reminders',
    version: '1.0.0',
    meta: { name: 'Reminders', description: 'Reminds people of things.', icon: 'notification' },
    uses: { catalogs: { core: CORE } },
    capabilities: { notify: { contract: 'core:notify', description: 'Reminders for you and your team.' } },
    grants: { remind: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'To remind you and the people you work with.' } },
    state: {
      sent: { type: 'integer', initial: 0, scope: 'user', description: 'How many were sent.' },
      problem: { type: 'string', initial: '', scope: 'user', description: 'Why the last one failed.' },
    },
    actions: {
      remind: send('send', { title: TITLE, body: BODY, view: 'item', viewInput: { item: 'rent' } }),
      remindNowhere: send('send', { title: 'Nowhere', view: 'nowhere' }),
      remindUnfit: send('send', { title: 'Unfit', view: 'item', viewInput: { item: 5 } }),
      remindBea: send('sendTo', { to: 'bea', title: 'Look at this', body: 'From Ana.', view: 'item', viewInput: { item: 'shared' } }),
      remindStranger: send('sendTo', { to: 'zed', title: 'To nobody here' }),
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Reminders',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', id: 'sent', props: { value: '=`sent ${state.sent}`' } },
                { control: 'core:text', id: 'problem', props: { value: '=`problem ${state.problem}`' } },
                button('remind', 'Remind me', 'remind'),
                button('nowhere', 'Nowhere', 'remindNowhere'),
                button('unfit', 'Unfit', 'remindUnfit'),
                button('bea', 'Tell Bea', 'remindBea'),
                button('stranger', 'Tell a stranger', 'remindStranger'),
              ],
            },
          },
          item: {
            title: 'Item',
            input: { item: { type: 'string', description: 'Which item.' } },
            body: { control: 'core:text', id: 'which', props: { value: '=`item ${view.item}`' } },
          },
        },
      },
      agent: { instructions: 'Use remind to remind the person.' },
    },
  };
}
