/** The form an app's visual surface is drawn in: one view and no navigation is a card; anything else is a page. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { def, open, viewDef } from './helpers.ts';
import { renderText, surfaceForm } from '../src/index.ts';

const text = { control: 'core:text', props: { value: 'Hello' } };
const opensOther = { control: 'core:button', props: { label: 'Other' }, on: { press: { navigate: 'other' } } };

test('an app with exactly one view and no navigation is drawn as a card', async () => {
  const one = viewDef(text);
  assert.equal(surfaceForm(one), 'card');
  const { session } = await open(one);
  assert.equal(session.current().form, 'card');
  session.dispose();
});

test('an app with two views is drawn as a page, even without navigation', async () => {
  const two = viewDef(opensOther, {}, { other: { title: 'Other', body: text } });
  assert.equal(surfaceForm(two), 'page');
  const { session } = await open(two);
  assert.equal(session.current().form, 'page');
  session.dispose();
});

test('an app of one view with navigation is drawn as a page', async () => {
  const navigated = def({ surfaces: { visual: { start: 'home', navigation: [{ view: 'home', label: 'Home', icon: 'app' }], views: { home: { title: 'Home', body: text } } } } });
  assert.equal(surfaceForm(navigated), 'page');
  const { session } = await open(navigated);
  assert.equal(session.current().form, 'page');
  session.dispose();
});

test('a definition without a visual surface, or not a definition at all, is a page', () => {
  assert.equal(surfaceForm(def({})), 'page');
  assert.equal(surfaceForm(null), 'page');
  assert.equal(surfaceForm({ surfaces: { visual: { views: {} } } }), 'page');
});

test('the text of a look says at its top that an app of one view is drawn as a card, and says nothing of it for a page', async () => {
  const card = await open(viewDef(text));
  const lines = renderText(card.session.current()).split('\n');
  assert.equal(lines[0], 'drawn as a card');
  card.session.dispose();
  const page = await open(viewDef(opensOther, {}, { other: { title: 'Other', body: text } }));
  assert.equal(renderText(page.session.current()).includes('drawn as a card'), false);
  page.session.dispose();
});
