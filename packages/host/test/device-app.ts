/** The app the tests of the person's device use. */
import { CORE } from './helpers.ts';

export const COPIED = 'Copied by Whereabouts';

/**
 * Where the device is, and copying and pasting, each the result of one press; a failure is shown with its code and words.
 * With `atOpen`, the app also finds where the device is by itself each time a session of it opens.
 */
export function deviceApp(options: { atOpen?: boolean } = {}): Record<string, unknown> {
  const problem = { set: 'state.problem', to: '=`${error.code} ${error.message}`' };
  const locate = (precision: string): Record<string, unknown> => ({
    description: `Find where the device is (${precision}).`,
    steps: [
      { set: 'state.problem', to: '' },
      { set: 'state.tries', to: '=state.tries + 1' },
      { call: 'location.current', with: { precision }, as: 'p', onError: [problem] },
      { set: 'state.here', to: '=p == null ? "none" : `${p.latitude} ${p.longitude} ${p.accuracy}`' },
    ],
  });
  const button = (id: string, label: string, run: string): Record<string, unknown> => ({ control: 'core:button', id, props: { label }, on: { press: { run } } });
  return {
    oad: '0.2',
    id: 'com.example.whereabouts',
    version: '1.0.0',
    meta: { name: 'Whereabouts', description: 'Shows where you are, and copies and pastes text.' },
    uses: { catalogs: { core: CORE } },
    capabilities: {
      location: { contract: 'core:location', description: 'Where your device is.' },
      clipboard: { contract: 'core:clipboard', description: 'Your clipboard.' },
    },
    grants: {
      where: { capability: 'location', scopes: ['location.current'], reason: 'To show where you are.' },
      copying: { capability: 'clipboard', scopes: ['clipboard.write', 'clipboard.read'], reason: 'To copy and paste text.' },
    },
    state: {
      here: { type: 'string', initial: '', scope: 'user', description: 'Where the device was found.' },
      copied: { type: 'string', initial: '', scope: 'user', description: 'Whether the text was copied.' },
      pasted: { type: 'string', initial: '', scope: 'user', description: 'What was pasted.' },
      problem: { type: 'string', initial: '', scope: 'user', description: 'Why the last step failed.' },
      tries: { type: 'integer', initial: 0, scope: 'user', description: 'How many presses ran.' },
    },
    actions: {
      locate: locate('approximate'),
      locatePrecisely: locate('precise'),
      copy: {
        description: 'Copy a line of text.',
        steps: [
          { set: 'state.problem', to: '' },
          { set: 'state.tries', to: '=state.tries + 1' },
          { call: 'clipboard.write', with: { text: COPIED }, as: 'ok', onError: [problem] },
          { set: 'state.copied', to: '=ok == null ? "failed" : (ok ? "yes" : "no")' },
        ],
      },
      paste: {
        description: 'Paste what is on the clipboard.',
        steps: [
          { set: 'state.problem', to: '' },
          { set: 'state.tries', to: '=state.tries + 1' },
          { call: 'clipboard.read', with: {}, as: 'text', onError: [problem] },
          { set: 'state.pasted', to: '=text == null ? "nothing" : text' },
        ],
      },
    },
    ...(options.atOpen === true ? { rules: { whenOpened: { description: 'Finds where the device is as the app opens.', when: { lifecycle: 'open' }, do: [{ run: 'locate' }] } } } : {}),
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Whereabouts',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', id: 'here', props: { value: '=`here ${state.here}`' } },
                { control: 'core:text', id: 'copied', props: { value: '=`copied ${state.copied}`' } },
                { control: 'core:text', id: 'pasted', props: { value: '=`pasted ${state.pasted}`' } },
                { control: 'core:text', id: 'problem', props: { value: '=`problem ${state.problem}`' } },
                { control: 'core:text', id: 'tries', props: { value: '=`tries ${state.tries}`' } },
                button('locate', 'Where am I', 'locate'),
                button('precise', 'Exactly where', 'locatePrecisely'),
                button('copy', 'Copy', 'copy'),
                button('paste', 'Paste', 'paste'),
              ],
            },
          },
        },
      },
      agent: { instructions: 'Use locate to find where the person is.' },
    },
  };
}

