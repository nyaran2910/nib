// Draws its own screen: `mount` gets a page of its own instead of describing one with `view`.
export default {
  activate(nib) {
    nib.containers.register({
      kind: "board",
      title: "Sketch",
      description: "Draw with finger, pen or mouse",
      icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17c4-10 6-10 7-4s3 6 5 0 4-6 6-4"/></svg>',
      async mount(el) {
        el.innerHTML = '<canvas style="display:block;width:100%;height:100%;touch-action:none"></canvas>';
        const canvas = el.firstChild;
        const context = canvas.getContext("2d");
        const strokes = (await nib.storage.get("strokes")) ?? [];

        const draw = () => {
          const scale = devicePixelRatio;
          canvas.width = canvas.clientWidth * scale;
          canvas.height = canvas.clientHeight * scale;
          context.scale(scale, scale);
          context.lineWidth = 2.5;
          context.lineCap = context.lineJoin = "round";
          context.strokeStyle = getComputedStyle(document.body).color;
          for (const stroke of strokes) {
            context.beginPath();
            stroke.forEach(([x, y], at) => (at ? context.lineTo(x, y) : context.moveTo(x, y)));
            context.stroke();
          }
        };
        new ResizeObserver(draw).observe(canvas);

        let stroke = null;
        canvas.onpointerdown = (event) => {
          canvas.setPointerCapture(event.pointerId);
          strokes.push((stroke = [[event.offsetX, event.offsetY]]));
        };
        canvas.onpointermove = (event) => {
          if (!stroke) return;
          stroke.push([Math.round(event.offsetX), Math.round(event.offsetY)]);
          draw();
        };
        canvas.onpointerup = canvas.onpointercancel = () => {
          stroke = null;
          nib.storage.set("strokes", strokes);
        };
      },
    });
  },
};
