/**
 * A built-in copy of the core catalog's default design system
 * (catalogs/core/default.oaddesign.json), used when a session is given no
 * registry to find it in. A test keeps the copy equal to the file.
 */
import type { Design } from '@openappdefinition/core';

export const DEFAULT_DESIGN_ID = 'org.openappdefinition.design.default';
export const DEFAULT_DESIGN_RANGE = '^0.1.0';

export const DEFAULT_DESIGN: Design = {
  "oadDesign": "0.1",
  "id": "org.openappdefinition.design.default",
  "version": "0.1.0",
  "meta": {
    "name": "OAD Default",
    "description": "A neutral, accessible house style for apps built from the OAD core catalog. Quiet surfaces, one accent color, a distinct color per status tone, a categorical palette for chart series and canvas shapes that stays distinguishable under common color vision deficiencies, and a dark mode with the same contrast guarantees.",
    "publisher": "Open App Definition",
    "license": "Apache-2.0"
  },
  "tokens": {
    "color": {
      "surface": "#ffffff",
      "surfaceRaised": "#f5f6f8",
      "surfaceSunken": "#eceef1",
      "text": "#1b1f24",
      "textMuted": "#59616b",
      "border": "#d3d7dc",
      "outline": "#7b838d",
      "accent": "#2a5bd7",
      "onAccent": "#ffffff",
      "focus": "#2a5bd7",
      "neutral": "#59616b",
      "info": "#1f6fb2",
      "success": "#1e7a46",
      "warning": "#965500",
      "danger": "#c0352b",
      "category1": "#2a78d6",
      "category2": "#eb6834",
      "category3": "#1baf7a",
      "category4": "#eda100",
      "category5": "#e87ba4",
      "category6": "#008300",
      "category7": "#6250d6",
      "category8": "#e34948"
    },
    "space": {
      "small": 8,
      "medium": 16,
      "large": 32
    },
    "type": {
      "body": {
        "family": "system-ui",
        "size": 16,
        "weight": 400,
        "lineHeight": 1.5
      },
      "caption": {
        "family": "system-ui",
        "size": 13,
        "weight": 400,
        "lineHeight": 1.4
      },
      "emphasis": {
        "family": "system-ui",
        "size": 16,
        "weight": 600,
        "lineHeight": 1.5
      },
      "heading1": {
        "family": "system-ui",
        "size": 28,
        "weight": 700,
        "lineHeight": 1.2
      },
      "heading2": {
        "family": "system-ui",
        "size": 22,
        "weight": 600,
        "lineHeight": 1.25
      },
      "heading3": {
        "family": "system-ui",
        "size": 18,
        "weight": 600,
        "lineHeight": 1.3
      },
      "figure": {
        "family": "system-ui",
        "size": 32,
        "weight": 600,
        "lineHeight": 1.1
      }
    },
    "radius": {
      "small": 4,
      "medium": 8,
      "large": 16
    },
    "motion": {
      "quick": 120,
      "standard": 200,
      "slow": 320
    }
  },
  "modes": {
    "dark": {
      "color": {
        "surface": "#17191c",
        "surfaceRaised": "#1f2226",
        "surfaceSunken": "#111315",
        "text": "#eceef1",
        "textMuted": "#a9b0b9",
        "border": "#3a3f46",
        "outline": "#858d97",
        "accent": "#8ab0ff",
        "onAccent": "#0b1a33",
        "focus": "#8ab0ff",
        "neutral": "#a9b0b9",
        "info": "#6cb4f0",
        "success": "#5ccb8c",
        "warning": "#e3a84e",
        "danger": "#f4837a",
        "category1": "#3987e5",
        "category2": "#d95926",
        "category3": "#199e70",
        "category4": "#c98500",
        "category5": "#d55181",
        "category6": "#008300",
        "category7": "#9085e9",
        "category8": "#e66767"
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
