/**
 * A look also reads the first screen as it is before any answer from a
 * service has arrived, and says when that screen has problems the answered
 * screen does not have.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { look, lookText } from '../src/look.ts';
import { CORE, NOW, here, writeApp } from './look-fixtures.ts';

function weatherApp(guarded: boolean): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-weather',
    version: '1.0.0',
    meta: { name: 'Weather', description: "Today's weather." },
    uses: { catalogs: { core: CORE } },
    capabilities: { weather: { contract: 'core:http', description: 'A weather service.', config: { origin: 'https://api.example.com' } } },
    grants: { readWeather: { capability: 'weather', scopes: ['http.read'], reason: 'Reads the weather.' } },
    state: { forecast: { type: 'core:HttpResponse', source: { call: 'weather.get', with: { path: '/today' } }, sensitive: false, description: "Today's forecast." } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Weather',
            body: { control: 'core:text', props: { value: guarded ? '=state.forecast != null ? `${state.forecast.body.temp} degrees` : "Loading"' : '=`${state.forecast.body.temp} degrees`' } },
          },
        },
      },
    },
  };
}

const SAMPLE = { weather: { get: { status: 200, headers: { 'content-type': 'application/json' }, body: { temp: 21 } } } };

test('a screen that cannot be drawn before the first answer is said in a note, the same on every look', async (t) => {
  const path = writeApp(t, weatherApp(false), SAMPLE);
  const r = await look({ definition: path }, { now: NOW, acts: [] });
  assert.equal(r.ok, true);
  assert.match(r.screens[0]!.text, /paragraph \(text\) "21 degrees"/, 'the screen itself is read once the answer came');
  const note = r.notes.find((n) => n.startsWith('before the first answer from weather arrived'));
  assert.match(note ?? '', /^before the first answer from weather arrived, the screen had \d+ problems? that it does not have once answered; the first: note \(placeholder\) stands in for org\.openappdefinition\.core:text, which could not be drawn: /, r.notes.join('\n'));
  const again = await look({ definition: path }, { now: NOW, acts: [] });
  assert.equal(lookText(again), lookText(r));
});

test('a screen that waits well for its answer, like the converter\'s, gives no such note', async (t) => {
  const guarded = await look({ definition: writeApp(t, weatherApp(true), SAMPLE) }, { now: NOW, acts: [] });
  assert.match(guarded.screens[0]!.text, /"21 degrees"/);
  assert.ok(!guarded.notes.some((n) => n.startsWith('before the first answer')), guarded.notes.join('\n'));
  const converter = await look({ definition: join(here, 'look-apps', 'converter', 'app.oad.json') }, { now: NOW, acts: [] });
  assert.match(converter.screens[0]!.text, /group \(stat\) "1 US dollar today" value "0\.9512 euros"/);
  assert.ok(!converter.notes.some((n) => n.startsWith('before the first answer')), converter.notes.join('\n'));
});

/** The weather app with a shared reading, which a rule that runs as the app opens or installs reads from the same service. */
function ruleApp(lifecycle: 'open' | 'install'): Record<string, unknown> {
  const app = weatherApp(true);
  app['state'] = { ...(app['state'] as Record<string, unknown>), temp: { type: 'integer?', scope: 'shared', description: 'The reading the rule took.' } };
  app['rules'] = { start: { description: 'Takes a reading.', when: { lifecycle }, do: [{ call: 'weather.get', with: { path: '/now' }, as: 'r' }, { set: 'state.temp', to: '=r.body.temp' }] } };
  (app['surfaces'] as { visual: { views: { home: Record<string, unknown> } } }).visual.views.home['body'] = {
    control: 'core:stack',
    children: [
      { control: 'core:text', props: { value: '=state.forecast != null ? `${state.forecast.body.temp} degrees` : "Loading"' } },
      { control: 'core:text', props: { value: '=`reading ${state.temp}`' } },
    ],
  };
  return app;
}

test('a rule that calls the service as the app opens or installs is answered: the app opens in ordinary time and shows what the rule did', async (t) => {
  for (const lifecycle of ['open', 'install'] as const) {
    const path = writeApp(t, ruleApp(lifecycle), SAMPLE);
    const r = await look({ definition: path }, { now: NOW, acts: [], timeoutMs: 8000 });
    assert.equal(r.ok, true, `${lifecycle}: ${r.failure}`);
    assert.ok(!r.notes.some((n) => /time limit|had not come to rest/.test(n)), r.notes.join('\n'));
    assert.match(r.screens[0]!.text, /paragraph \(text\) "reading 21"/, lifecycle);
    assert.match(r.screens[0]!.text, /paragraph \(text\) "21 degrees"/, lifecycle);
    // The screen before the first answer could not be read, and nothing is said of it.
    assert.ok(!r.notes.some((n) => n.startsWith('before the first answer')), r.notes.join('\n'));
    const again = await look({ definition: path }, { now: NOW, acts: [], timeoutMs: 8000 });
    assert.equal(lookText(again), lookText(r));
  }
});
