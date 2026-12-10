import forms from '@tailwindcss/forms';
import containerQueries from '@tailwindcss/container-queries';

// Mismos tokens que la maqueta (antes se cargaban desde el CDN de Tailwind).
export default {
  content: ['./index.html', './src/**/*.js'],
  theme: {
    extend: {
      colors: {
        surface: 'var(--bg-surface)',
        'on-surface': 'var(--text-primary)',
        'surface-paper': 'var(--bg-paper)',
        'surface-subtle': 'var(--bg-subtle)',
        primary: 'var(--btn-primary-bg)',
        'on-primary': 'var(--btn-primary-text)',
        charcoal: 'var(--text-code)',
        'slate-ink': 'var(--text-secondary)',
        'slate-muted': 'var(--text-muted)',
        hairline: 'var(--border-hairline)',
        'hairline-subtle': 'var(--border-subtle)',
        vermilion: 'var(--accent-vermilion)',
      },
      fontFamily: {
        title: ['"Inter"', 'sans-serif'],
        body: ['"Inter"', 'sans-serif'],
        label: ['"Inter"', 'sans-serif'],
        code: ['"Source Code Pro"', 'monospace'],
        telemetry: ['"Source Code Pro"', 'monospace'],
      },
      fontSize: {
        'title-sm': ['15px', { lineHeight: '22px', letterSpacing: '-0.2px', fontWeight: '500' }],
        'body-md': ['13px', { lineHeight: '20px', fontWeight: '400' }],
        'body-sm': ['12px', { lineHeight: '18px', fontWeight: '400' }],
        'label-md': ['12px', { lineHeight: '16px', letterSpacing: '0.1px', fontWeight: '500' }],
        'label-sm': ['11px', { lineHeight: '14px', letterSpacing: '0.2px', fontWeight: '400' }],
        'code-md': ['13px', { lineHeight: '22px', fontWeight: '400' }],
        'code-sm': ['11px', { lineHeight: '16px', letterSpacing: '0.3px', fontWeight: '400' }],
        telemetry: ['10px', { lineHeight: '14px', letterSpacing: '0.6px', fontWeight: '500' }],
      },
    },
  },
  plugins: [forms, containerQueries],
};
