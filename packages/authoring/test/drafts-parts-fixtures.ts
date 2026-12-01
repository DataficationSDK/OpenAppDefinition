/**
 * Apps that include other apps, for the tests of parts: a small tally made to
 * be included and a day that includes it, and a quote that reads a web
 * address with the morning page that includes it and its sample document.
 */

type App = Record<string, unknown>;

/** A tally toward a goal, made to be included: it exports its goal as an input, its count, its action, its event and its view. */
export function tally(version = '1.0.0', id = 'com.example.tally'): App {
  return { ...(structuredClone(TALLY) as App), id, version };
}

/** A day that includes the tally as `glasses`, by the id and range given. */
export function day(range = '^1.0.0', options: { id?: string; tallyId?: string; digest?: string; source?: string } = {}): App {
  const d = structuredClone(DAY) as { id: string; uses: { definitions: { tallyApp: Record<string, string> } } };
  d.id = options.id ?? d.id;
  d.uses.definitions.tallyApp = { id: options.tallyId ?? 'com.example.tally', version: range, ...(options.digest === undefined ? {} : { digest: options.digest }), ...(options.source === undefined ? {} : { source: options.source }) };
  return d as unknown as App;
}

/**
 * An app that includes the app with `includedId` (when given) and is
 * itself made to be included, with `id`: the links of a chain of parts.
 */
export function link(id: string, includedId?: string): App {
  const core = { id: 'org.openappdefinition.core', version: '^0.2.0' };
  return {
    oad: '0.2',
    id,
    version: '1.0.0',
    meta: { name: id.split('.').pop(), description: 'A link of a chain of parts.' },
    uses: { catalogs: { core }, ...(includedId === undefined ? {} : { definitions: { next: { id: includedId, version: '^1.0.0' } } }) },
    ...(includedId === undefined ? {} : { parts: { inner: { definition: 'next' } } }),
    state: { n: { type: 'integer', initial: 1, description: 'A number.' } },
    exports: { state: ['n'], views: ['card'] },
    surfaces: { visual: { start: 'card', views: { card: { title: 'Link', body: { control: 'core:stack', children: [{ control: 'core:text', props: { value: `=\`${id} \${state.n}\`` } }, ...(includedId === undefined ? [] : [{ part: 'inner', view: 'card' }])] } } } } },
  };
}

/** A part that reads a quote from a web address and may send it to other people, which the person is asked to allow. */
export function quotePart(): App {
  return structuredClone(QUOTE) as App;
}

/** A morning page that includes the quote as `quote` and narrows its request. */
export function morning(): App {
  return structuredClone(MORNING) as App;
}

/** The morning page's sample document: the part's service, which the parent does not map, under `quote.web`. */
export function quoteSample(): App {
  return structuredClone(QUOTE_SAMPLE) as App;
}

const TALLY = {
  "oad": "0.2",
  "id": "com.example.tally",
  "version": "1.0.0",
  "meta": {
    "name": "Tally",
    "description": "Counts toward a goal."
  },
  "uses": {
    "catalogs": {
      "core": {
        "id": "org.openappdefinition.core",
        "version": "^0.2.0"
      }
    }
  },
  "state": {
    "goal": {
      "type": "integer",
      "initial": 3,
      "description": "The count to reach."
    },
    "count": {
      "type": "integer",
      "initial": 0,
      "description": "The count so far."
    }
  },
  "actions": {
    "add": {
      "description": "Count one more.",
      "steps": [
        {
          "set": "state.count",
          "to": "=state.count + 1"
        },
        {
          "if": "state.count == state.goal",
          "then": [
            {
              "emit": "goalReached",
              "with": {
                "count": "=state.count"
              }
            }
          ]
        }
      ]
    }
  },
  "exports": {
    "inputs": {
      "goal": "state.goal"
    },
    "state": [
      "count"
    ],
    "actions": [
      "add"
    ],
    "events": [
      "goalReached"
    ],
    "views": [
      "summary"
    ]
  },
  "surfaces": {
    "visual": {
      "start": "summary",
      "views": {
        "summary": {
          "title": "Tally",
          "body": {
            "control": "core:stack",
            "children": [
              {
                "control": "core:progress",
                "props": {
                  "label": "Count",
                  "value": "=state.count",
                  "max": "=state.goal"
                }
              },
              {
                "control": "core:button",
                "props": {
                  "label": "Add one"
                },
                "on": {
                  "press": {
                    "run": "add"
                  }
                }
              }
            ]
          }
        }
      }
    }
  }
};

const DAY = {
  "oad": "0.2",
  "id": "com.example.day",
  "version": "1.0.0",
  "meta": {
    "name": "Day",
    "description": "A day with a tally of glasses."
  },
  "uses": {
    "catalogs": {
      "core": {
        "id": "org.openappdefinition.core",
        "version": "^0.2.0"
      }
    },
    "definitions": {
      "tallyApp": {
        "id": "com.example.tally",
        "version": "^1.0.0"
      }
    }
  },
  "parts": {
    "glasses": {
      "definition": "tallyApp",
      "with": {
        "goal": "=state.target"
      }
    }
  },
  "state": {
    "target": {
      "type": "integer",
      "initial": 2,
      "description": "Glasses to drink."
    },
    "said": {
      "type": "string",
      "initial": "Keep going.",
      "description": "What the day says."
    },
    "drunk": {
      "type": "integer",
      "derive": "parts.glasses.state.count",
      "description": "Glasses so far."
    }
  },
  "actions": {
    "drink": {
      "description": "One more glass.",
      "steps": [
        {
          "run": "glasses.add"
        }
      ]
    }
  },
  "rules": {
    "cheer": {
      "description": "Cheer when the goal is reached.",
      "when": {
        "event": "glasses.goalReached"
      },
      "do": [
        {
          "set": "state.said",
          "to": "=`Done: ${event.count} glasses.`"
        }
      ]
    }
  },
  "surfaces": {
    "visual": {
      "start": "home",
      "views": {
        "home": {
          "title": "Day",
          "body": {
            "control": "core:stack",
            "children": [
              {
                "control": "core:text",
                "props": {
                  "value": "=state.said"
                }
              },
              {
                "control": "core:text",
                "props": {
                  "value": "=`Drunk: ${state.drunk}`"
                }
              },
              {
                "part": "glasses",
                "view": "summary"
              },
              {
                "control": "core:button",
                "props": {
                  "label": "Drink"
                },
                "on": {
                  "press": {
                    "run": "drink"
                  }
                }
              }
            ]
          }
        }
      }
    }
  }
};

const QUOTE = {
  "oad": "0.2",
  "id": "com.example.quote",
  "version": "1.0.0",
  "meta": {
    "name": "Quote of the day",
    "description": "A short quote from a quotes service, and another one when you ask."
  },
  "uses": {
    "catalogs": {
      "core": {
        "id": "org.openappdefinition.core",
        "version": "^0.2.0"
      }
    }
  },
  "capabilities": {
    "web": {
      "contract": "core:http",
      "description": "The quotes service.",
      "config": {
        "origin": "https://quotes.example.com"
      }
    },
    "tell": {
      "contract": "core:notify",
      "description": "Sends today's quote to people you name."
    }
  },
  "grants": {
    "readQuotes": {
      "capability": "web",
      "scopes": [
        "http.read"
      ],
      "reason": "Read a quote from the quotes service. Nothing about you is sent.",
      "where": "input.path == '/v1/quote'",
      "rate": {
        "count": 20,
        "per": "P1D"
      }
    },
    "shareQuote": {
      "capability": "tell",
      "scopes": [
        "notify.others"
      ],
      "reason": "Send today's quote to the people you name, when you ask.",
      "rate": {
        "count": 5,
        "per": "P1D"
      }
    }
  },
  "state": {
    "asked": {
      "type": "integer",
      "initial": 0,
      "description": "How many quotes were asked for."
    },
    "answer": {
      "type": "core:HttpResponse",
      "sensitive": false,
      "description": "The service's answer.",
      "source": {
        "call": "web.get",
        "with": {
          "path": "/v1/quote",
          "query": {
            "n": "=string(state.asked)"
          }
        }
      }
    },
    "text": {
      "type": "string",
      "derive": "state.answer != null && state.answer.status == 200 ? default(state.answer.body.text, '') : ''",
      "description": "The quote."
    },
    "author": {
      "type": "string",
      "derive": "state.answer != null && state.answer.status == 200 ? default(state.answer.body.author, '') : ''",
      "description": "Who said it."
    }
  },
  "actions": {
    "next": {
      "description": "Ask for another quote.",
      "steps": [
        {
          "set": "state.asked",
          "to": "=state.asked + 1"
        },
        {
          "emit": "newQuote",
          "with": {
            "number": "=state.asked"
          }
        }
      ]
    },
    "share": {
      "description": "Send today's quote to someone.",
      "input": {
        "to": {
          "type": "string",
          "description": "Who to send it to, by their id."
        }
      },
      "steps": [
        {
          "call": "tell.sendTo",
          "with": {
            "to": "=input.to",
            "title": "Today's quote",
            "body": "=state.text"
          }
        }
      ]
    }
  },
  "exports": {
    "state": [
      "text",
      "author"
    ],
    "actions": [
      "next"
    ],
    "events": [
      "newQuote"
    ],
    "views": [
      "card"
    ]
  },
  "surfaces": {
    "visual": {
      "start": "card",
      "views": {
        "card": {
          "title": "Quote of the day",
          "body": {
            "control": "core:stack",
            "children": [
              {
                "control": "core:text",
                "props": {
                  "value": "=state.text == '' ? 'No quote yet.' : `“${state.text}”`"
                }
              },
              {
                "control": "core:text",
                "when": "state.author != ''",
                "props": {
                  "value": "=`${state.author}`"
                }
              },
              {
                "control": "core:button",
                "props": {
                  "label": "Another quote"
                },
                "on": {
                  "press": {
                    "run": "next"
                  }
                }
              }
            ]
          }
        }
      }
    }
  }
};

const MORNING = {
  "oad": "0.2",
  "id": "com.example.morning",
  "version": "1.0.0",
  "meta": {
    "name": "Morning page",
    "description": "A morning page: three things for today and a quote to start with."
  },
  "uses": {
    "catalogs": {
      "core": {
        "id": "org.openappdefinition.core",
        "version": "^0.2.0"
      }
    },
    "definitions": {
      "quoteApp": {
        "id": "com.example.quote",
        "version": "^1.0.0"
      }
    }
  },
  "parts": {
    "quote": {
      "definition": "quoteApp",
      "grants": {
        "readQuotes": {
          "rate": {
            "count": 5,
            "per": "P1D"
          }
        }
      }
    }
  },
  "state": {
    "today": {
      "type": "string",
      "initial": "Walk, write, call home",
      "description": "Three things for today."
    },
    "quotesRead": {
      "type": "integer",
      "initial": 0,
      "description": "Quotes read this morning, besides the first."
    },
    "byLine": {
      "type": "string",
      "derive": "parts.quote.state.author == '' ? 'A quote is on its way.' : `Today's quote is by ${parts.quote.state.author}.`",
      "description": "Who today's quote is by."
    }
  },
  "actions": {
    "anotherQuote": {
      "description": "Ask the quote for another one.",
      "steps": [
        {
          "run": "quote.next"
        }
      ]
    }
  },
  "rules": {
    "countQuotes": {
      "description": "Count each new quote.",
      "when": {
        "event": "quote.newQuote"
      },
      "do": [
        {
          "set": "state.quotesRead",
          "to": "=event.number"
        }
      ]
    }
  },
  "surfaces": {
    "visual": {
      "start": "home",
      "views": {
        "home": {
          "title": "Morning page",
          "body": {
            "control": "core:stack",
            "children": [
              {
                "control": "core:text",
                "props": {
                  "value": "=`Today: ${state.today}`"
                }
              },
              {
                "control": "core:text",
                "props": {
                  "value": "=state.byLine"
                }
              },
              {
                "part": "quote",
                "view": "card"
              },
              {
                "control": "core:button",
                "props": {
                  "label": "New quote for the morning",
                  "emphasis": "high"
                },
                "on": {
                  "press": {
                    "run": "anotherQuote"
                  }
                }
              },
              {
                "control": "core:text",
                "props": {
                  "value": "=`Quotes read: ${state.quotesRead + 1}`"
                }
              }
            ]
          }
        }
      }
    }
  }
};

const QUOTE_SAMPLE = {
  "quote.web": {
    "get": {
      "status": 200,
      "headers": {
        "content-type": "application/json"
      },
      "body": {
        "text": "Well begun is half done.",
        "author": "Aristotle"
      }
    }
  }
};
