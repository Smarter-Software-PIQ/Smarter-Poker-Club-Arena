const FRAME = /chrome-(?:case|row|stat|readout|active)\.webp|var\(--(?:arena-(?:frame|row|stat|readout|active)|cashier-(?:key|lit|row|wallet-(?:row|readout))|ca-help-(?:active|stat|frame)|hud-rim(?:-lit)?|mtt-steel|(?:sd|pc)-(?:case|readout|stat|row|active))\)/;
// Compile the shared nine-slice vocabulary into Matte Silver V2. Keep each
// transparent border's layout width (also used for touch targets and spacing).
// The inherited tokens reset at header/footer boundaries, so even reused
// controls there keep their original art, radius and focus treatment.
module.exports = () => ({
  postcssPlugin: 'matte-silver-v2',
  Once(root) {
    root.walkRules((rule) => {
      const frames = rule.nodes.filter(
        (d) => d.type === 'decl' && /^border-image(-source)?$/.test(d.prop) &&
          FRAME.test(d.value) && !d.value.includes('--sd-body-image')
      );
      if (!frames.length) return;
      for (const frame of frames) {
        frame.value = `var(--sd-body-image, ${frame.value})`;
      }
      const important = frames.some((d) => d.important);
      for (const [prop, token, fallback] of [
        ['border-radius', '--sd-body-radius', '0'],
        ['outline', '--sd-body-outline', 'revert'],
        ['outline-offset', '--sd-body-offset', '0'],
      ]) {
        const existing = rule.nodes.filter((d) => d.prop === prop);
        for (const d of existing) d.value = `var(${token}, ${d.value})`;
        if (!existing.length) rule.append({ prop, value: `var(${token}, ${fallback})`, important });
      }
    });
  },
});
module.exports.postcss = true;
