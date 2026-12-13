// Lightning bolt plus a toll arm. Served by the Worker so icon routes do not depend on the asset binding.
const ICON_SVG = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\" role=\"img\" aria-label=\"ZapToll\">\n  <rect width=\"32\" height=\"32\" rx=\"8\" fill=\"#101412\"/>\n  <path d=\"M6 9.5h15\" fill=\"none\" stroke=\"#e2f08a\" stroke-width=\"2\" stroke-linecap=\"round\"/>\n  <path d=\"M21 6.5v6\" fill=\"none\" stroke=\"#e2f08a\" stroke-width=\"2\" stroke-linecap=\"round\"/>\n  <path d=\"M18 14.2 12 21.2h4.2L14.2 28l9-10.2h-4.6l1.4-3.6z\" fill=\"#e6b15a\"/>\n</svg>\n";

function decode(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export const iconSvg = ICON_SVG;
export const iconPng = decode("iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAp0lEQVR4nN3XzQmAMAyG4Y5QxOkcyW1cyYNnN9BTwb9gEr+kqUKO9n2QFmxKxJP7bkMO1TGNijBe8UeEd/yG+B1gXkc+wCJehoUICzgupB01ABFv+wuE2ANNAZZpOI0r4Bovw33/E4CKuwAQcTOABKQCSOJwABVwAbxFqgK0G9IUUPUUcNcxOQWSteAA6Vri/0J4HAXQfEkYQBPP2tuRSTzE5dQaQ3V2lvAWbyiDVJ4AAAAASUVORK5CYII=");
export const faviconIco = decode("AAABAAEAICAAAAEAIADgAAAAFgAAAIlQTkcNChoKAAAADUlIRFIAAAAgAAAAIAgGAAAAc3p69AAAAKdJREFUeJzd180JgDAMhuGOUMTpHMltXMmDZzfQU8G/YBK/pKlCjvZ9kBZsSsST+25DDtUxjYowXvFHhHf8hvgdYF5HPsAiXoaFCAs4LqQdNQARb/sLhNgDTQGWaTiNK+AaL8N9/xOAirsAEHEzgASkAkjicAAVcAG8RaoCtBvSFFD1FHDXMTkFkrXgAOla4v9CeBwF0HxJGEATz9rbkUk8xOXUGkN1dpbwFm8og1SeAAAAAElFTkSuQmCC");
