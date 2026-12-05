/** @type {import('tailwindcss').Config} */
function dsColor(varName) {
  return ({ opacityValue }) => {
    if (opacityValue === undefined) {
      return `var(${varName})`
    }
    const numeric = Number(opacityValue)
    if (Number.isFinite(numeric)) {
      const percent = Math.round(numeric * 10000) / 100
      return `color-mix(in srgb, var(${varName}) ${percent}%, transparent)`
    }
    return `color-mix(in srgb, var(${varName}) calc(${opacityValue} * 100%), transparent)`
  }
}

export default {
  darkMode: ['selector', '[data-theme="dark"]'],
  content: [
    './src/renderer/index.html',
    './src/renderer/src/**/*.{ts,tsx}',
    './node_modules/streamdown/dist/**/*.js'
  ],
  theme: {
    extend: {
      fontFamily: { sans: ['var(--ds-ui-font)'] },
      colors: {
        accent: {
          DEFAULT: dsColor('--ds-accent'),
          foreground: '#ffffff',
          soft: 'var(--ds-accent-soft)'
        },
        background: dsColor('--ds-bg-canvas'),
        foreground: dsColor('--ds-text'),
        border: dsColor('--ds-border'),
        muted: {
          DEFAULT: dsColor('--ds-surface-subtle'),
          foreground: dsColor('--ds-text-muted')
        },
        sidebar: dsColor('--ds-bg-sidebar'),
        primary: {
          DEFAULT: dsColor('--ds-accent'),
          foreground: '#ffffff'
        },
        ds: {
          main: dsColor('--ds-bg-main'),
          bg: dsColor('--ds-bg-main'),
          page: dsColor('--ds-bg-main'),
          sidebar: dsColor('--ds-bg-sidebar'),
          canvas: dsColor('--ds-bg-canvas'),
          card: dsColor('--ds-surface-card'),
          surface: dsColor('--ds-surface-card'),
          elevated: dsColor('--ds-surface-elevated'),
          subtle: dsColor('--ds-surface-subtle'),
          panel: dsColor('--ds-surface-subtle'),
          'surface-subtle': dsColor('--ds-surface-subtle'),
          hover: dsColor('--ds-surface-hover'),
          border: dsColor('--ds-border'),
          'border-muted': dsColor('--ds-border-muted'),
          'border-strong': dsColor('--ds-border-strong'),
          ink: dsColor('--ds-text'),
          'text-primary': dsColor('--ds-text'),
          muted: dsColor('--ds-text-muted'),
          faint: dsColor('--ds-text-faint'),
          success: dsColor('--ds-success'),
          'success-soft': 'var(--ds-success-soft)',
          danger: dsColor('--ds-danger'),
          'danger-soft': 'var(--ds-danger-soft)',
          'diff-added': dsColor('--ds-diff-added'),
          'diff-added-soft': 'var(--ds-diff-added-soft)',
          'diff-removed': dsColor('--ds-diff-removed'),
          'diff-removed-soft': 'var(--ds-diff-removed-soft)',
          skill: dsColor('--ds-skill'),
          'skill-soft': 'var(--ds-skill-soft)',
          userbubble: 'var(--ds-bubble-user)',
          userbubbleFg: dsColor('--ds-bubble-user-fg')
        }
      },
      boxShadow: {
        composer: 'var(--ds-shadow-composer)',
        shell: 'var(--ds-shadow-shell)',
        panel: 'var(--ds-shadow-panel)'
      },
      borderRadius: {
        xl: '14px',
        '2xl': '18px',
        '3xl': '22px'
      }
    }
  },
  plugins: []
}
