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
