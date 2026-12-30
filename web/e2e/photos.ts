import type { Page } from "@playwright/test";
import { deflateSync } from "node:zlib";
import { expect } from "./fixtures";

/** Photos that are drawn here, and are of nobody and nothing. */

const crc = (bytes: Buffer) => {
  let left = ~0;
  for (const byte of bytes) {
    left ^= byte;
    for (let bit = 0; bit < 8; bit += 1) left = (left >>> 1) ^ (left & 1 ? 0xedb88320 : 0);
  }
  return ~left >>> 0;
};

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc(body));
  return Buffer.concat([length, body, sum]);
}

/** A sky over hills, with some figures before them. Each number is another one. As a PNG. */
export function drawn(number: number, width = 480, height = 320): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.writeUInt8(8, 8);
  head.writeUInt8(2, 9);
  const rows = Buffer.alloc((1 + 3 * width) * height);
  const warm = (number * 37) % 90;
  const people = 1 + (number % 5);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const [u, v] = [x / width, y / height];
      const hill = 0.55 + 0.12 * Math.sin(u * 5 + number) + 0.05 * Math.sin(u * 13 + 2 * number);
      let color = [150 + warm + 60 * v, 165 + 40 * v + warm / 3, 190 - warm + 30 * v];
      if (v > hill) color = [95 + warm / 2, 110 + warm / 4 - 40 * (v - hill), 80];
      for (let one = 0; one < people; one += 1) {
        const at = (one + 1) / (people + 1);
        const isHead = Math.hypot((u - at) * (width / height), v - 0.52) < 0.045;
        const isBody = Math.abs(u - at) * (width / height) < 0.07 && v > 0.57 && v < 0.9;
        if (isHead) color = [205, 170, 140];
        else if (isBody) color = [50 + 45 * one, 55 + 20 * one, 75 + 10 * number];
      }
      const place = y * (1 + 3 * width) + 1 + 3 * x;
      color.forEach((value, index) => (rows[place + index] = Math.max(0, Math.min(255, value))));
    }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export interface Details {
  caption?: { type: "text"; text: string; marks?: { type: string }[] }[];
  credit?: string;
  taken?: object | null;
  place_id?: number | null;
  people?: number[];
  permission?: string;
  note?: string;
}

/** Sends them as the screen does, with what is written about each, and waits for their copies. */
export async function addPhotos(
  page: Page,
  details: Details[],
  { width = 480, height = 320 } = {},
): Promise<number[]> {
  const headers = { Origin: new URL(page.url()).origin };
  const ids: number[] = [];
  for (const [index, about] of details.entries()) {
    const picture = index % 4 === 3 ? drawn(index, height, width) : drawn(index, width, height);
    const key = `photo${String(index).padStart(7, "0")}`;
    const file_name = `scan-${String(index + 1).padStart(4, "0")}.png`;
    const begun = await page.request.post("/api/uploads", {
      data: { purpose: "photo", file_name, bytes: picture.length, key },
      headers,
    });
    const { id: upload_id } = (await begun.json()) as { id: number };
    await page.request.put(`/api/uploads/${upload_id}/file?at=0`, {
      data: picture,
      headers: { ...headers, "Content-Type": "application/octet-stream" },
    });
    const made = await page.request.post("/api/photos", { data: { key, upload_id }, headers });
    expect(made.ok(), await made.text()).toBe(true);
    const { photo } = (await made.json()) as { photo: { id: number; revision: number } };
    ids.push(photo.id);
    if (Object.keys(about).length === 0) continue;
    const saved = await page.request.put(`/api/photos/${photo.id}`, {
      data: {
        ...{ revision: photo.revision, caption: [], credit: "", taken: null, place_id: null },
        ...{ people: [], permission: "", note: "", ...about },
      },
      headers,
    });
    expect(saved.ok(), await saved.text()).toBe(true);
  }
  await expect(async () => {
    const { photos } = (await (await page.request.get("/api/photos")).json()) as {
      photos: { state: string }[];
    };
    expect(photos.filter(({ state }) => state === "waits")).toEqual([]);
  }).toPass({ timeout: 60_000 });
  return ids;
}
