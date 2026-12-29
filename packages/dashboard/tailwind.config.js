/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        hawk: {
          bg: 'var(--hawk-bg)',
          surface: 'var(--hawk-surface)',
          surface2: 'var(--hawk-surface2)',
          surface3: 'var(--hawk-surface3)',
          border: 'var(--hawk-border)',
          'border-subtle': 'var(--hawk-border-subtle)',
          raised: 'var(--hawk-raised)',
          accent: 'var(--hawk-accent)',
          orange: 'var(--hawk-orange)',
          green: 'var(--hawk-green)',
          amber: 'var(--hawk-amber)',
          red: 'var(--hawk-red)',
          cyan: '#06b6d4',
          purple: '#a78bfa',
          text: 'var(--hawk-text)',
          text2: 'var(--hawk-text2)',
          text3: 'var(--hawk-text3)',
        },
      },
      // 12 pixels is hard to read for a whole sentence.
      fontSize: { xs: ['0.8125rem', '1.25rem'] },
      fontFamily: {
        mono: ['ui-monospace', 'SF Mono', 'Menlo', 'Consolas', 'monospace'],
        display: ['system-ui', 'sans-serif'],
        body: ['system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
