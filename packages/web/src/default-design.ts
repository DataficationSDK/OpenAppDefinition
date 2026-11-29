/**
 * The tokens and modes of the default design system
 * (`catalogs/core/default.oaddesign.json`), used when a host root is created
 * without a design system. A test keeps this copy equal to the catalog file.
 */
import type { DesignSystem } from './theme.ts';

export const DEFAULT_DESIGN: DesignSystem = {
  tokens: {
    color: {
      surface: '#ffffff',
      surfaceRaised: '#f5f6f8',
      surfaceSunken: '#f6f7f9',
      text: '#16181d',
      textMuted: '#5b6270',
      border: '#e3e6eb',
      outline: '#868c97',
      accent: '#0f6e6e',
      onAccent: '#ffffff',
      focus: '#0f6e6e',
      neutral: '#5b6270',
      info: '#2456b8',
      success: '#1d6b45',
      warning: '#8a5300',
      danger: '#9c2f14',
      category1: '#008c84',
      category2: '#c86d33',
      category3: '#3d63b0',
      category4: '#a5801f',
      category5: '#a4508e',
      category6: '#3e9757',
      category7: '#7563cf',
      category8: '#c94f49'
    },
    space: {
      small: 8,
      medium: 16,
      large: 24
    },
    type: {
      body: {
        family: 'Inter',
        size: 15,
        weight: 400,
        lineHeight: 1.5
      },
      caption: {
        family: 'Inter',
        size: 13,
        weight: 400,
        lineHeight: 1.4
      },
      emphasis: {
        family: 'Inter',
        size: 15,
        weight: 600,
        lineHeight: 1.5
      },
      heading1: {
        family: 'Space Grotesk',
        size: 26,
        weight: 600,
        lineHeight: 1.2
      },
      heading2: {
        family: 'Space Grotesk',
        size: 20,
        weight: 600,
        lineHeight: 1.3
      },
      heading3: {
        family: 'Space Grotesk',
        size: 17,
        weight: 600,
        lineHeight: 1.35
      },
      figure: {
        family: 'Space Grotesk',
        size: 32,
        weight: 600,
        lineHeight: 1.1
      }
    },
    radius: {
      small: 6,
      medium: 8,
      large: 20
    },
    motion: {
      quick: 120,
      standard: 200,
      slow: 320
    },
    shadow: {
      low: { offset: 1, blur: 3, opacity: 0.2 },
      medium: { offset: 3, blur: 8, opacity: 0.18 },
      high: { offset: 8, blur: 18, opacity: 0.2 }
    }
  },
  modes: {
    dark: {
      color: {
        surface: '#1b1e24',
        surfaceRaised: '#1f2226',
        surfaceSunken: '#121418',
        text: '#e9ebef',
        textMuted: '#a3aab6',
        border: '#2e333c',
        outline: '#6f7785',
        accent: '#4db6ae',
        onAccent: '#0a1f1e',
        focus: '#4db6ae',
        neutral: '#a3aab6',
        info: '#8fb0f5',
        success: '#6cc597',
        warning: '#e0aa55',
        danger: '#f08e74',
        category1: '#1fa197',
        category2: '#cc7a45',
        category3: '#5a82cf',
        category4: '#ae8b28',
        category5: '#bc6aa5',
        category6: '#4fa866',
        category7: '#8c7de0',
        category8: '#da6660'
      },
      shadow: {
        low: { offset: 1, blur: 3, opacity: 0.5 },
        medium: { offset: 3, blur: 8, opacity: 0.5 },
        high: { offset: 8, blur: 18, opacity: 0.55 }
      }
    }
  }
};
