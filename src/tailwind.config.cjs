module.exports = {
  darkMode: 'class',
  content: ['./src/index.html', './src/i18n.json', './privacy.html'],
  theme: {
    extend: {
      fontFamily: { sans: ['Inter', '"Noto Sans JP"', 'sans-serif'] },
      colors: {
        zunda: {
          DEFAULT: '#1A1C1A', // 黒白ハチワレの黒
          light: '#4A4C4A',
        },
        surface: '#FAFAFA', // 白部分
      },
    },
  },
};
