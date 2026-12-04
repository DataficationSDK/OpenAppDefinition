/** Apps the whole-road tests create through the model's tools. */
import { todo } from './server-page-fixtures.ts';

const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

/** The to-do app, which also asks to send the person notifications before it opens. */
export function asking(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.todo',
    version: '1.0.0',
    meta: { name: 'To-do', description: 'A to-do list.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { notify: { contract: 'core:notify', description: 'Tells you about your list.', required: false } },
    // Notifying other people reaches beyond the app, so the host asks for it; a notice to the person alone it would not ask for.
    grants: { tellMe: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Tells you, and the people you share it with, when the list is done.', required: true } },
    types: { Todo: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, done: { type: 'boolean' } }, required: ['id', 'title', 'done'], additionalProperties: false } },
    state: {
      todos: { type: 'Todo[]', initial: [], description: 'Every thing to do.' },
      left: { type: 'integer', derive: 'state.todos.count(t, !t.done)', description: 'How many are left.' },
    },
    actions: {
      addTodo: { description: 'Add one.', input: { title: { type: 'string', description: 'What.' } }, require: [{ that: 'size(trim(input.title)) > 0', message: 'Say what to do.' }], steps: [{ append: 'state.todos', value: { id: '=uuid()', title: '=trim(input.title)', done: false } }] },
      setDone: { description: 'Tick one.', input: { id: { type: 'string', description: 'Which.' }, done: { type: 'boolean', description: 'Done or not.' } }, steps: [{ patch: 'state.todos', where: 'item.id == input.id', with: { done: '=input.done' } }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'To-do',
            state: { title: { type: 'string?', description: 'What is typed.' } },
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:form', props: { submitLabel: 'Add' }, on: { submit: [{ run: 'addTodo', with: { title: "=default(view.title, '')" } }, { set: 'view.title', to: null }] }, children: [{ control: 'core:textInput', props: { label: 'New thing to do', required: true }, bind: { value: 'view.title' } }] },
                { control: 'core:text', props: { value: '=`${state.left} left of ${size(state.todos)}`' } },
                { control: 'core:list', props: { label: 'To-do list', items: '=state.todos', empty: 'Nothing to do.' }, slots: { item: { control: 'core:toggle', props: { label: '=item.title', value: '=item.done' }, on: { change: { run: 'setDone', with: { id: '=item.id', done: '=event.value' } } } } } },
              ],
            },
          },
        },
      },
    },
  };
}

/** A small app of its own: the to-do list under another id and name, with its own button. */
export function small(n: number): Record<string, unknown> {
  const d = todo({ id: `com.example.list${n}`, meta: { name: `List ${n}`, description: `List number ${n}.` } });
  const visual = (d['surfaces'] as { visual: { views: { home: { title: string; body: { children: { props: Record<string, unknown> }[] } } } } }).visual;
  visual.views.home.title = `List ${n}`;
  visual.views.home.body.children[1]!.props['label'] = `Add to list ${n}`;
  return d;
}

/** An app that keeps a file the person chooses: its button asks the person to choose one, a step only the person can take. */
export function papers(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.papers',
    version: '1.0.0',
    meta: { name: 'Papers', description: 'Keeps a file you choose.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { files: { contract: 'core:files', description: 'Your files.' } },
    grants: { myFiles: { capability: 'files', scopes: ['files.pick', 'files.read'], reason: 'To keep a file you choose.' } },
    state: { picked: { type: 'integer', initial: -1, scope: 'user', description: 'How many files were chosen last.' } },
    actions: { choose: { description: 'Choose a file.', steps: [{ call: 'files.pick', with: {}, as: 'files' }, { set: 'state.picked', to: '=size(files)' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Papers',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`picked ${state.picked}`' } },
                { control: 'core:button', props: { label: 'Choose' }, on: { press: { run: 'choose' } } },
              ],
            },
          },
        },
      },
    },
  };
}

/** The to-do list that asks, as it opens, for `n` things it needs, each a request of its own on the sheet. */
export function askingMany(n: number): Record<string, unknown> {
  const d = asking();
  d['id'] = `com.example.todo${n}`;
  const grants: Record<string, unknown> = {};
  for (let i = 1; i <= n; i++) {
    // Each grant notifies other people, which the host asks for; a notice to the person alone it would not ask for.
    grants[`tell${i}`] = { capability: 'notify', scopes: ['notify.others'], reason: `Tells the people on list ${i} when the list is done.`, required: true };
  }
  d['grants'] = grants;
  return d;
}

/**
 * A counter whose Reset is marked `confirm`: run by the person it asks in
 * place, run by an agent of theirs it asks in the host's confirmation
 * dialog. `rows` lines of text below its buttons make it as tall as wanted.
 */
export function confirming(rows = 0): Record<string, unknown> {
  const lines = Array.from({ length: rows }, (_, i) => ({ control: 'core:text', props: { value: `Row ${i + 1} of the long list` } }));
  return {
    oad: '0.2',
    id: 'com.example.counter',
    version: '1.0.0',
    meta: { name: 'Counter', description: 'Counts presses.' },
    uses: { catalogs: { core: CORE } },
    state: { count: { type: 'integer', initial: 3, description: 'How many presses.' } },
    actions: {
      bump: { description: 'Add one.', steps: [{ set: 'state.count', to: '=state.count + 1' }] },
      reset: { description: 'Start again from zero, and forget every press so far.', confirm: true, steps: [{ set: 'state.count', to: 0 }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Counter',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`Count ${state.count}`' } },
                { control: 'core:button', props: { label: 'Go' }, on: { press: { run: 'bump' } } },
                { control: 'core:button', props: { label: 'Reset' }, on: { press: { run: 'reset' } } },
                ...lines,
              ],
            },
          },
        },
      },
    },
  };
}
