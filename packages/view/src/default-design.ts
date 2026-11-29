/**
 * A built-in copy of the core catalog's default design system
 * (catalogs/core/default.oaddesign.json), used when a session is given no
 * registry to find it in. A test keeps the copy equal to the file.
 */
import type { Design } from '@openappdefinition/core';

export const DEFAULT_DESIGN_ID = 'org.openappdefinition.design.default';
export const DEFAULT_DESIGN_RANGE = '^0.2.0';

export const DEFAULT_DESIGN: Design = {
  "oadDesign": "0.2",
  "id": "org.openappdefinition.design.default",
  "version": "0.2.0",
  "meta": {
    "name": "OAD Default",
    "description": "A calm data workspace for apps built from the OAD core catalog: a cool ground behind white surfaces, dark ink, one deep teal accent, pill buttons, generous radii and hierarchy made with type and space. Text is set in Inter and headings and figures in Space Grotesk. Each status tone has a tint and an ink of its own hue, a categorical palette for chart series and canvas shapes keeps neighbouring series apart by lightness and under common color vision deficiencies, and a dark mode keeps the same contrast.",
    "publisher": "Open App Definition",
    "license": "Apache-2.0"
  },
  "tokens": {
    "color": {
      "surface": "#ffffff",
      "surfaceRaised": "#f5f6f8",
      "surfaceSunken": "#f6f7f9",
      "text": "#16181d",
      "textMuted": "#5b6270",
      "border": "#e3e6eb",
      "outline": "#868c97",
      "accent": "#0f6e6e",
      "onAccent": "#ffffff",
      "focus": "#0f6e6e",
      "neutral": "#5b6270",
      "info": "#2456b8",
      "success": "#1d6b45",
      "warning": "#8a5300",
      "danger": "#9c2f14",
      "category1": "#008c84",
      "category2": "#c86d33",
      "category3": "#3d63b0",
      "category4": "#a5801f",
      "category5": "#a4508e",
      "category6": "#3e9757",
      "category7": "#7563cf",
      "category8": "#c94f49"
    },
    "space": {
      "small": 8,
      "medium": 16,
      "large": 24
    },
    "type": {
      "body": {
        "family": "Inter",
        "size": 15,
        "weight": 400,
        "lineHeight": 1.5
      },
      "caption": {
        "family": "Inter",
        "size": 13,
        "weight": 400,
        "lineHeight": 1.4
      },
      "emphasis": {
        "family": "Inter",
        "size": 15,
        "weight": 600,
        "lineHeight": 1.5
      },
      "heading1": {
        "family": "Space Grotesk",
        "size": 26,
        "weight": 600,
        "lineHeight": 1.2
      },
      "heading2": {
        "family": "Space Grotesk",
        "size": 20,
        "weight": 600,
        "lineHeight": 1.3
      },
      "heading3": {
        "family": "Space Grotesk",
        "size": 17,
        "weight": 600,
        "lineHeight": 1.35
      },
      "figure": {
        "family": "Space Grotesk",
        "size": 32,
        "weight": 600,
        "lineHeight": 1.1
      }
    },
    "radius": {
      "small": 6,
      "medium": 8,
      "large": 20
    },
    "motion": {
      "quick": 120,
      "standard": 200,
      "slow": 320
    },
    "shadow": {
      "low": { "offset": 1, "blur": 3, "opacity": 0.2 },
      "medium": { "offset": 3, "blur": 8, "opacity": 0.18 },
      "high": { "offset": 8, "blur": 18, "opacity": 0.2 }
    }
  },
  "modes": {
    "dark": {
      "color": {
        "surface": "#1b1e24",
        "surfaceRaised": "#1f2226",
        "surfaceSunken": "#121418",
        "text": "#e9ebef",
        "textMuted": "#a3aab6",
        "border": "#2e333c",
        "outline": "#6f7785",
        "accent": "#4db6ae",
        "onAccent": "#0a1f1e",
        "focus": "#4db6ae",
        "neutral": "#a3aab6",
        "info": "#8fb0f5",
        "success": "#6cc597",
        "warning": "#e0aa55",
        "danger": "#f08e74",
        "category1": "#1fa197",
        "category2": "#cc7a45",
        "category3": "#5a82cf",
        "category4": "#ae8b28",
        "category5": "#bc6aa5",
        "category6": "#4fa866",
        "category7": "#8c7de0",
        "category8": "#da6660"
      },
      "shadow": {
        "low": { "offset": 1, "blur": 3, "opacity": 0.5 },
        "medium": { "offset": 3, "blur": 8, "opacity": 0.5 },
        "high": { "offset": 8, "blur": 18, "opacity": 0.55 }
      }
    }
  },
  "variants": {
    "org.openappdefinition.core:button": {
      "primary": {
        "emphasis": "high"
      },
      "secondary": {
        "emphasis": "medium"
      },
      "quiet": {
        "emphasis": "low"
      },
      "danger": {
        "emphasis": "high",
        "destructive": true
      }
    },
    "org.openappdefinition.core:stack": {
      "row": {
        "direction": "horizontal",
        "align": "center"
      },
      "toolbar": {
        "direction": "horizontal",
        "gap": "small",
        "align": "center"
      },
      "section": {
        "direction": "vertical",
        "gap": "large"
      }
    },
    "org.openappdefinition.core:grid": {
      "dashboard": {
        "columns": 3,
        "gap": "medium"
      },
      "gallery": {
        "columns": 4,
        "gap": "small"
      }
    },
    "org.openappdefinition.core:group": {
      "card": {
        "emphasis": "high"
      },
      "plain": {
        "emphasis": "low"
      }
    },
    "org.openappdefinition.core:text": {
      "caption": {
        "style": "caption"
      },
      "emphasis": {
        "style": "emphasis"
      }
    },
    "org.openappdefinition.core:badge": {
      "info": {
        "tone": "info"
      },
      "success": {
        "tone": "success"
      },
      "warning": {
        "tone": "warning"
      },
      "danger": {
        "tone": "danger"
      }
    },
    "org.openappdefinition.core:alert": {
      "error": {
        "tone": "danger"
      },
      "notice": {
        "tone": "warning",
        "dismissible": true
      },
      "confirmation": {
        "tone": "success",
        "dismissible": true
      }
    },
    "org.openappdefinition.core:image": {
      "thumbnail": {
        "size": "small",
        "fit": "cover"
      },
      "hero": {
        "size": "fill",
        "fit": "cover"
      }
    }
  },
  "catalogs": [],
  "agent": {
    "toolNaming": "camelCase",
    "errorStyle": "Say what failed in plain words, then what to try next."
  }
};
