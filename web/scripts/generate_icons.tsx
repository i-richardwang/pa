import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { renderToStaticMarkup } from "react-dom/server";
import { ProductIcon } from "../src/ui/shell/product_icon.tsx";

const assets = resolve(import.meta.dirname, "../public");
const mark = renderToStaticMarkup(<ProductIcon />);
// Keep the entire mark inside Android's central safe circle (80% of the tile width).
function tile(radius: number) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="512" height="512" color="#1a1a1a">
  <rect width="100" height="100" rx="${radius}" fill="#f2f2f2"/>
  <g transform="translate(12 12) scale(.76)">${mark}</g>
</svg>\n`;
}

const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
});
try {
  const page = await browser.newPage({ colorScheme: "light" });
  async function png(svg: string, size: number) {
    const data = await page.evaluate(
      async ({ svg, size }) => {
        const img = new Image();
        img.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        canvas.getContext("2d")!.drawImage(img, 0, 0, size, size);
        return canvas.toDataURL().split(",")[1];
      },
      { svg, size },
    );
    return Buffer.from(data, "base64");
  }
  for (const size of [180, 192, 512]) {
    const name = size === 180 ? "apple-touch-icon.png" : `icon-${size}.png`;
    await writeFile(resolve(assets, name), await png(tile(0), size));
  }
  const favicon = await readFile(resolve(assets, "favicon.svg"), "utf8");
  const sizes = [16, 32, 48];
  const images = await Promise.all(sizes.map((size) => png(favicon, size)));
  // ICONDIR followed by one 16-byte ICONDIRENTRY per embedded PNG.
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  for (const [index, image] of images.entries()) {
    const entry = 6 + index * 16;
    header[entry] = header[entry + 1] = sizes[index];
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(image.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += image.length;
  }
  await writeFile(resolve(assets, "favicon.ico"), Buffer.concat([header, ...images]));
  const pluginAssets = resolve(import.meta.dirname, "../../plugins/pa-studio/assets");
  await mkdir(pluginAssets, { recursive: true });
  await writeFile(resolve(pluginAssets, "logo.svg"), tile(22));
} finally {
  await browser.close();
}
