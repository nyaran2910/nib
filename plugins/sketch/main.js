// Draws its own screen: `mount` gets a page of its own instead of describing one with `view`. The
// panel keeps its drawing in the plugin's storage, a ```sketch block inside the note itself.
const WIDTH = 1000;

/** One stroke per line, as points on a sheet 1000 wide, so a drawing looks the same on every device. */
const write = (strokes) => strokes.map((stroke) => stroke.map((point) => point.join(",")).join(" ")).join("\n");
const read = (text) =>
  text
    .split("\n")
    .map((line) =>
      line
        .split(" ")
        .map((point) => point.split(",").map(Number))
        .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y)),
    )
    .filter((stroke) => stroke.length > 0);

function sketch(el, style, strokes, save) {
  el.innerHTML = `<canvas style="display:block;width:100%;${style};touch-action:none"></canvas>`;
  const canvas = el.firstChild;
  const context = canvas.getContext("2d");

  const draw = () => {
    canvas.width = canvas.clientWidth * devicePixelRatio;
    canvas.height = canvas.clientHeight * devicePixelRatio;
    const scale = canvas.width / WIDTH;
    context.scale(scale, scale);
    context.lineWidth = (2.5 * devicePixelRatio) / scale;
    context.lineCap = context.lineJoin = "round";
    context.strokeStyle = getComputedStyle(document.body).color;
    for (const stroke of strokes) {
      context.beginPath();
      context.moveTo(...stroke[0]);
      for (const point of stroke) context.lineTo(...point);
      context.stroke();
    }
  };
  new ResizeObserver(draw).observe(canvas);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => setTimeout(draw, 100));

  const point = (event) =>
    [event.offsetX, event.offsetY].map((at) => Math.round((at * WIDTH) / canvas.clientWidth));
  let stroke = null;
  canvas.onpointerdown = (event) => {
    canvas.setPointerCapture(event.pointerId);
    strokes.push((stroke = [point(event)]));
    draw();
  };
  canvas.onpointermove = (event) => {
    if (!stroke) return;
    stroke.push(point(event));
    draw();
  };
  canvas.onpointerup = canvas.onpointercancel = () => {
    if (!stroke) return;
    stroke = null;
    save(write(strokes));
  };
}

export default {
  activate(nib) {
    const ja = nib.language === "ja";
    nib.containers.register({
      kind: "board",
      title: ja ? "スケッチ" : "Sketch",
      description: ja ? "指やペン、マウスで描く" : "Draw with finger, pen or mouse",
      icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17c4-10 6-10 7-4s3 6 5 0 4-6 6-4"/></svg>',
      async mount(el) {
        const saved = (await nib.storage.get("board")) ?? "";
        sketch(el, "height:100%", read(saved), (text) => nib.storage.set("board", text));
      },
    });

    nib.blocks.register({
      lang: "sketch",
      mount: (el, block) =>
        sketch(
          el,
          "aspect-ratio:2;border-radius:8px;background:var(--nib-sidebar-bg)",
          read(block.text),
          block.write,
        ),
    });
  },
};
