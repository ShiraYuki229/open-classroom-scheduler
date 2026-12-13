// Drives the running dev server in Chrome and checks each phase's live behavior.
// Usage: node scripts/live-check.mjs <phase1|phase2|...|all> [--url http://127.0.0.1:5173] [--shots <dir>]
import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const args = process.argv.slice(2);
const phase = args.find((a) => !a.startsWith("--")) ?? "all";
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const URL = opt("url", "http://127.0.0.1:5173/");
const SHOTS = opt("shots", path.join(process.env.TMPDIR ?? "/tmp", "classroom-scheduler-shots"));
const CHROME = process.env.CHROME_PATH ?? "/usr/local/bin/google-chrome";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(SHOTS, { recursive: true });

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

async function shot(page, name) {
  const file = path.join(SHOTS, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  return file;
}

// Session boxes on the timetable grid that cover part of another; lab groups at the same time sit side by side.
function overlappingBoxes(page) {
  return page.locator('[data-testid="tt-grid"] .tt-col').evaluateAll((cols) =>
    cols.flatMap((col) => {
      const boxes = [...col.querySelectorAll(".tt-session")].map((el) => ({ id: el.dataset.sessionId, r: el.getBoundingClientRect() }));
      const cross = (a, b) => a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5 && a.left < b.right - 0.5 && b.left < a.right - 0.5;
      return boxes.filter((b, i) => boxes.slice(0, i).some((o) => cross(b.r, o.r))).map((b) => b.id);
    }),
  );
}

async function freshPage(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(URL);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  return { context, page, errors };
}

const phases = {
  async phase1(browser) {
    const { context, page, errors } = await freshPage(browser);
    await page.getByRole("tab", { name: /Data/ }).click();
    await page.getByTestId("csv-input").setInputFiles(path.join(ROOT, "src/data/sample-curriculum.csv"));
    await page.getByText("Source: sample-curriculum.csv", { exact: true }).waitFor();
    const count = async (id) => (await page.getByTestId(`count-${id}`).textContent())?.trim();
    const expected = {
      "paired-empty": "1,252",
      "hours-differ": "138",
      "department-variants": "43",
      "text-prerequisites": "8",
      "dangling-references": "6",
      "elective-placeholders": "8",
      "elective-pool": "18",
      "no-classroom": "20",
      "off-grid-hours": "531",
      "title-variants": "26",
      "stray-spaces": "1,253",
    };
    for (const [id, value] of Object.entries(expected)) {
      const got = await count(id);
      check(`phase1: health report shows ${id} = ${value}`, got === value, `got ${got}`);
    }
    const rowsStat = await page.locator(".stat").first().textContent();
    check("phase1: loaded file has 1,252 rows", rowsStat?.includes("1,252") ?? false, rowsStat ?? "");
    const pairText = await page.locator('[data-issue="paired-empty"]').textContent();
    check("phase1: pairs handling says 15 pairs, 5 missing", /15 lecture-lab pairs, 5 of them missing/.test(pairText ?? ""));
    await page.locator('[data-reference="ENG150-4"] input').waitFor();
    const suggestion = await page.locator('[data-reference="ENG150-4"] input').inputValue();
    check("phase1: ENG150-4 offers a suggested course code", (suggestion ?? "").length > 0, suggestion);
    await shot(page, "phase1-data-screen");
    await page.locator('[data-issue="hours-differ"] summary').click();
    await page.locator('[data-testid="health-report"]').screenshot({ path: path.join(SHOTS, "phase1-health-report.png") });
    check("phase1: no console errors", errors.length === 0, errors.join(" | "));
    await context.close();
  },

  async phase2(browser) {
    const { context, page, errors } = await freshPage(browser);
    await page.getByRole("tab", { name: /Setup/ }).click();
    const expectedCounts = { "BSENG 1-A": 18, "BSENG 2-A": 25, "BSMFG 4-A": 16, "BSENR 4-A": 3 };
    for (const [id, n] of Object.entries(expectedCounts)) {
      const text = await page.getByTestId(`section-count-${id}`).textContent();
      check(`phase2: ${id} shows ${n} sessions in Term 1`, text === `${id}: ${n} sessions`, text ?? "");
    }

    const roomRow = (name) => page.locator(`[data-testid="rooms-table"] tr[data-room="${name}"]`);
    await roomRow("ENG 301").getByLabel("Seats").fill("52");
    await roomRow("ENG 301").getByLabel("Building").fill("Edited Hall");
    const blocked = roomRow("ENG Lab 1").locator("td").nth(4).locator("input");
    await blocked.fill("Wed 12:00-13:00; Sat 17:00-21:00");
    await blocked.blur();
    await page.waitForTimeout(400);
    await page.reload();
    await page.getByRole("tab", { name: /Setup/ }).click();
    const seats = await roomRow("ENG 301").getByLabel("Seats").inputValue();
    const building = await roomRow("ENG 301").getByLabel("Building").inputValue();
    const blockedAfter = await roomRow("ENG Lab 1").locator("td").nth(4).locator("input").inputValue();
    check("phase2: room edit survives reload", seats === "52" && building === "Edited Hall", `${seats} / ${building}`);
    check("phase2: room blocked times survive reload", blockedAfter === "Wed 12:00-13:00; Sat 17:00-21:00", blockedAfter);

    const snapshot = () =>
      page.locator('[data-testid="rooms-table"] tbody tr').evaluateAll((rows) =>
        rows.map((tr) => [...tr.querySelectorAll("input, select")].map((el) => el.value).join(" | ")),
      );
    const before = await snapshot();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Export CSV" }).click(),
    ]);
    const exported = path.join(SHOTS, "rooms-export.csv");
    await download.saveAs(exported);
    await roomRow("Electrical Lab").getByRole("button", { name: "Remove" }).click();
    await page.getByRole("button", { name: "Add room" }).click();
    const changed = await snapshot();
    check("phase2: table changed before re-import", JSON.stringify(changed) !== JSON.stringify(before));
    await page.getByTestId("rooms-import").setInputFiles(exported);
    await page.getByText(/Imported 18 rooms/).waitFor();
    const after = await snapshot();
    check("phase2: rooms export → import round-trips", JSON.stringify(after) === JSON.stringify(before), `${after.length} rows`);
    await page.locator('[data-testid="rooms-card"]').screenshot({ path: path.join(SHOTS, "phase2-rooms.png") });
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, "phase2-setup-screen");
    check("phase2: no console errors", errors.length === 0, errors.join(" | "));
    await context.close();
  },

  async phase3(browser) {
    const { context, page, errors } = await freshPage(browser);
    await page.getByRole("tab", { name: /Priorities/ }).click();
    const LAB = ["eng-lab", "computer-lab", "physics-lab", "chemistry-lab", "electrical-lab"];
    const readOrder = () =>
      page.getByTestId("prio-row").evaluateAll((rows) =>
        rows.map((r, i) => ({
          rank: i + 1,
          id: r.dataset.sessionId,
          roomType: r.dataset.roomType,
          lead: !r.classList.contains("rides-along"),
          score: Number(r.querySelector('[data-testid="prio-score"]').textContent),
        })),
      );
    const scarceTypes = await page.locator("table tbody tr").evaluateAll((rows) =>
      rows
        .map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent))
        .filter((cells) => cells.length === 7 && Number(cells[6]) >= 0.5)
        .map((cells) => cells[0]),
    );
    const typeIds = { "Physics lab": "physics-lab", "Electrical lab": "electrical-lab", "Chemistry lab": "chemistry-lab", "Engineering lab": "eng-lab", "Computer/drafting lab": "computer-lab" };
    const scarce = scarceTypes.map((t) => typeIds[t]).filter(Boolean);
    const meanRank = (order, types) => {
      const ranks = order.filter((r) => types.includes(r.roomType)).map((r) => r.rank);
      return ranks.reduce((a, b) => a + b, 0) / ranks.length;
    };
    const slider = page.getByLabel("Room scarcity weight");
    const setWeight = async (label, id, value) => {
      await page.getByLabel(`${label} weight`).fill(String(value));
      await page.getByTestId(`weight-${id}`).filter({ hasText: new RegExp(`^${value}$`) }).waitFor();
    };

    const at10 = await readOrder();
    await shot(page, "phase3-scarcity-10");
    await setWeight("Room scarcity", "scarcity", 0);
    const at0 = await readOrder();
    await shot(page, "phase3-scarcity-0");
    await setWeight("Room scarcity", "scarcity", 10);
    const back = await readOrder();

    const leads10 = at10.filter((r) => r.lead);
    const leads0 = at0.filter((r) => r.lead);
    const k = leads10.filter((r) => scarce.includes(r.roomType)).length;
    check("phase3: Term 1 has scarce lab types", scarce.length > 0 && k > 0, `${scarce.join(", ")}; ${k} units`);
    check(
      "phase3: at weight 10 the scarce-room labs hold the top places",
      leads10.slice(0, k).every((r) => scarce.includes(r.roomType)),
      leads10.slice(0, k).map((r) => r.id.split("|")[0] + " " + r.roomType).join(", "),
    );
    check(
      "phase3: at weight 0 some of them drop out of the top places",
      !leads0.slice(0, k).every((r) => scarce.includes(r.roomType)),
      leads0.slice(0, k).map((r) => r.roomType).join(", "),
    );
    check(
      "phase3: scarce-room labs rank higher at 10 than at 0",
      meanRank(at10, scarce) < meanRank(at0, scarce),
      `mean rank ${meanRank(at0, scarce).toFixed(1)} at 0 → ${meanRank(at10, scarce).toFixed(1)} at 10`,
    );
    check("phase3: raising it back restores the order", JSON.stringify(back.map((r) => r.id)) === JSON.stringify(at10.map((r) => r.id)));

    for (const [label, id] of [
      ["Coupled courses", "coupled"],
      ["Long block", "longBlock"],
      ["Graduating year", "graduating"],
      ["Bottleneck course", "bottleneck"],
      ["Enrollment", "enrollment"],
      ["Many sections", "manySections"],
    ]) {
      await setWeight(label, id, 0);
    }
    const alone = (await readOrder()).filter((r) => r.lead);
    const lastLab = Math.max(...alone.filter((r) => LAB.includes(r.roomType) && r.score > 0).map((r) => r.rank));
    const firstLecture = Math.min(...alone.filter((r) => r.roomType === "lecture").map((r) => r.rank));
    check("phase3: with scarcity alone, labs with scarce rooms all rank above every lecture", lastLab < firstLecture, `last scored lab #${lastLab}, first lecture #${firstLecture}`);
    await shot(page, "phase3-scarcity-alone");
    await slider.fill("0");
    await page.getByTestId("weight-scarcity").filter({ hasText: /^0$/ }).waitFor();
    const allZero = await readOrder();
    check("phase3: with every weight at 0, lab scores drop to 0", allZero.every((r) => r.score === 0));
    check("phase3: all scores within 0–100", [...at0, ...at10, ...alone].every((r) => r.score >= 0 && r.score <= 100));
    await page.getByRole("button", { name: "Reset weights" }).click();

    await page.getByLabel("Filter by section").selectOption("BSENG 2-A");
    const firstExplain = await page.getByTestId("prio-row").first().locator(".prio-explain").textContent();
    check("phase3: score breakdown is shown", /^\d+ = room scarcity \d+/.test(firstExplain ?? ""), firstExplain ?? "");
    await page.getByTestId("priority-list").screenshot({ path: path.join(SHOTS, "phase3-bseng2a-list.png") });
    check("phase3: no console errors", errors.length === 0, errors.join(" | "));
    await context.close();
  },

  async phase4(browser) {
    const { context, page, errors } = await freshPage(browser);
    const workers = [];
    page.on("worker", (w) => workers.push(w.url()));
    await page.getByRole("tab", { name: /Setup/ }).click();
    await page.getByLabel("Term", { exact: true }).selectOption("2");
    await page.getByRole("tab", { name: /Timetable/ }).click();

    const generate = async () => {
      const before = await page.getByTestId("tt-status").textContent().catch(() => null);
      await page.getByRole("button", { name: /Generate timetable|Regenerate timetable/ }).click();
      await page.waitForFunction(
        (prev) => {
          const el = document.querySelector('[data-testid="tt-status"]');
          return el && el.textContent !== prev && !document.querySelector('[data-testid="tt-stale"]');
        },
        before,
      );
      const num = async (id) => Number((await page.getByTestId(id).textContent()).replace(/,/g, ""));
      return { placed: await num("tt-placed"), unplaced: await num("tt-unplaced-count"), ms: await num("tt-elapsed") };
    };
    const gridOverlaps = () => overlappingBoxes(page);
    const sessionsOnGrid = () => page.locator('[data-testid="tt-grid"] [data-testid="tt-session"]').count();

    const first = await generate();
    check("phase4: Term 2 generates with every session placed", first.placed === 187 && first.unplaced === 0, `${first.placed} placed, ${first.unplaced} unplaced`);
    check("phase4: the scheduler runs in a background worker", workers.some((u) => u.includes("scheduler.worker")), workers.join(", "));
    check("phase4: generation is under 2 seconds", first.ms < 2000, `${first.ms} ms`);

    await page.getByLabel("Section").selectOption("BSENG 1-A");
    const bseng1a = await sessionsOnGrid();
    const summary = await page.getByTestId("tt-summary").textContent();
    check("phase4: BSENG 1-A grid shows all 20 of its Term 2 sessions", bseng1a === 20 && summary.startsWith("20 sessions"), `${bseng1a} on grid; ${summary}`);
    check("phase4: BSENG 1-A grid has no overlapping sessions", (await gridOverlaps()).length === 0);
    await page.locator('[data-testid="tt-grid"] [data-testid="tt-session"]').first().click();
    const details = await page.getByTestId("selected-card").textContent();
    check("phase4: clicking a session shows its details and priority", /Priority#\d+ · \d+ = /.test(details), details.slice(0, 120));
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, "phase4-bseng1a-term2");

    await page.getByRole("button", { name: "By room" }).click();
    await page.getByLabel("Room").selectOption({ label: "ENG Lab 1 · Engineering lab" });
    const labCount = await sessionsOnGrid();
    const labTitles = await page.locator('[data-testid="tt-grid"] [data-testid="tt-session"]').evaluateAll((els) => els.map((e) => e.title));
    check("phase4: ENG Lab 1 grid shows its booked labs", labCount > 0 && labTitles.every((t) => t.includes("ENG Lab 1")), `${labCount} sessions`);
    check("phase4: ENG Lab 1 grid has no overlapping sessions", (await gridOverlaps()).length === 0);
    await shot(page, "phase4-eng-lab-1-term2");

    const removeRoom = async (name) => {
      await page.getByRole("tab", { name: /Setup/ }).click();
      await page.locator(`[data-testid="rooms-table"] tr[data-room="${name}"]`).getByRole("button", { name: "Remove" }).click();
      await page.getByRole("tab", { name: /Timetable/ }).click();
    };
    const unplacedItems = () =>
      page.getByTestId("unplaced-item").evaluateAll((els) =>
        els.map((el) => ({ id: el.dataset.sessionId, text: el.querySelector('[data-testid="unplaced-reason"]').textContent })),
      );

    await removeRoom("ENG Lab 3");
    const staleShown = await page.getByTestId("tt-stale").isVisible();
    check("phase4: removing a lab marks the timetable out of date", staleShown);
    const oneRemoved = await generate();
    const items1 = await unplacedItems();
    check(
      "phase4: with ENG Lab 3 removed, anything unplaced is explained",
      items1.every((u) => /Engineering lab/.test(u.text)),
      `${oneRemoved.unplaced} unplaced`,
    );

    await removeRoom("ENG Lab 2");
    const twoRemoved = await generate();
    const items2 = await unplacedItems();
    check(
      "phase4: with only ENG Lab 1 left, the Unplaced list explains each affected lab",
      twoRemoved.unplaced > 0 && items2.length === twoRemoved.unplaced && items2.every((u) => /^No Engineering lab (is free|has) /.test(u.text) && /Add a lab/.test(u.text)),
      items2.map((u) => `${u.id.split("|")[0]}: ${u.text}`).join(" / "),
    );
    await page.getByRole("button", { name: "By section" }).click();
    await page.getByTestId("unplaced-item").first().getByRole("button", { name: "Show section" }).click();
    const heading = await page.getByTestId("tt-heading").textContent();
    check("phase4: Show section opens the affected section", items2[0]?.id.startsWith(`${heading}|`) ?? false, heading);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, "phase4-unplaced-one-eng-lab");

    await removeRoom("ENG Lab 1");
    const noneLeft = await generate();
    const items3 = await unplacedItems();
    check(
      "phase4: with no ENG lab at all, every ENG lab session says there is no such room",
      noneLeft.unplaced > twoRemoved.unplaced && items3.every((u) => u.text.startsWith("There is no Engineering lab in the room list")),
      `${noneLeft.unplaced} unplaced`,
    );
    await shot(page, "phase4-unplaced-no-eng-lab");

    await page.getByRole("tab", { name: /Setup/ }).click();
    await page.getByRole("button", { name: "Reset to sample rooms" }).click();
    for (const [program, n] of [["BSENG", 3], ["BSMFG", 3], ["BSENR", 3]]) {
      for (const year of [1, 2, 3, 4]) await page.getByLabel(`${program} year ${year} sections`).fill(String(n));
    }
    await page.getByRole("tab", { name: /Timetable/ }).click();
    const big = await generate();
    check("phase4: speed check, 3 sections per cohort in under 2 seconds", big.ms < 2000, `${big.placed + big.unplaced} sessions in ${big.ms} ms, ${big.unplaced} unplaced`);
    check("phase4: no console errors", errors.length === 0, errors.join(" | "));
    await context.close();
  },

  async phase5(browser) {
    const { context, page, errors } = await freshPage(browser);
    const SLOT_H = 66;
    const PERIOD = 90;
    const DAY_START = 7 * 60 + 30;
    await page.getByRole("tab", { name: /Setup/ }).click();
    await page.getByLabel("Term", { exact: true }).selectOption("2");
    await page.getByRole("tab", { name: /Timetable/ }).click();
    await page.getByRole("button", { name: "Generate timetable" }).click();
    await page.getByTestId("tt-status").waitFor();
    await page.getByLabel("Section").selectOption("BSENG 1-A");

    const where = (id) =>
      page.evaluate(
        ({ id, SLOT_H, PERIOD, DAY_START }) => {
          const el = document.querySelector(`[data-testid="tt-grid"] [data-session-id="${CSS.escape(id)}"]`);
          if (!el) return null;
          const top = parseFloat(el.style.top) - 1;
          return {
            day: Number(el.closest(".tt-col").dataset.day),
            start: DAY_START + Math.round(top / SLOT_H) * PERIOD,
            minutes: Math.round((parseFloat(el.style.height) + 2) / SLOT_H) * PERIOD,
            pinned: Boolean(el.querySelector(".pin")),
          };
        },
        { id, SLOT_H, PERIOD, DAY_START },
      );
    const sessions = await page.locator('[data-testid="tt-grid"] [data-testid="tt-session"]').evaluateAll((els) => els.map((e) => e.dataset.sessionId));
    const all = Object.fromEntries(await Promise.all(sessions.map(async (id) => [id, await where(id)])));
    const lecture = sessions.find((id) => id.endsWith("|lec1") && !all[id].pinned);
    const target = sessions.find((id) => id !== lecture && (all[id].day !== all[lecture].day || all[id].start !== all[lecture].start) && !id.startsWith(lecture.replace(/lec1$/, "")));
    const columnBox = async (day) => page.locator(`[data-testid="tt-grid"] .tt-col[data-day="${day}"]`).boundingBox();
    const startDrag = async (id) => {
      const box = await page.locator(`[data-testid="tt-grid"] [data-session-id="${id}"]`).boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + 4);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 8, box.y + 12, { steps: 4 });
    };
    const hoverSlot = async (day, start) => {
      const col = await columnBox(day);
      const x = col.x + col.width / 2;
      const y = col.y + ((start - DAY_START) / PERIOD) * SLOT_H + 4;
      await page.mouse.move(x, y, { steps: 8 });
      // Chrome coalesces back-to-back dragover events, so settle at the target with spaced-out moves.
      for (const dx of [1, 0]) {
        await page.waitForTimeout(120);
        await page.mouse.move(x + dx, y);
      }
      await page.waitForTimeout(150);
    };

    const before = await where(lecture);
    await startDrag(lecture);
    await hoverSlot(all[target].day, all[target].start);
    const ghostClash = await page.getByTestId("tt-ghost").evaluate((el) => el.classList.contains("clash")).catch(() => false);
    const liveText = await page.getByTestId("move-status").textContent().catch(() => "");
    const targetCode = target.split("|")[0] && (await page.locator(`[data-session-id="${target}"] strong`).textContent());
    check("phase5: dragging a lecture onto the section's class shows the clash live", ghostClash && liveText.includes(`BSENG 1-A already has ${targetCode} then`), liveText);
    await shot(page, "phase5-clash-while-dragging");
    await page.mouse.up();
    await page.waitForTimeout(200);
    const afterRefused = await where(lecture);
    const refusedText = await page.getByTestId("move-status").textContent();
    check(
      "phase5: the clashing move is refused and the lecture stays put",
      JSON.stringify(afterRefused) === JSON.stringify(before) && refusedText.startsWith("Move refused."),
      `${refusedText}`,
    );

    const busyIn = (day, start, minutes) =>
      Object.entries(all).some(([id, p]) => id !== lecture && p.day === day && p.start < start + minutes && start < p.start + p.minutes);
    const meetsOn = (day) => Object.entries(all).some(([id, p]) => id !== lecture && id.startsWith(lecture.replace(/lec1$/, "")) && p.day === day);
    let free = null;
    for (const day of [3, 1, 4, 0, 2, 5]) {
      for (const start of [16.5 * 60, 18 * 60, 15 * 60]) {
        if (!free && start + before.minutes <= 21 * 60 && !busyIn(day, start, before.minutes) && day !== before.day && !meetsOn(day)) free = { day, start };
      }
    }
    await startDrag(lecture);
    await hoverSlot(free.day, free.start);
    const okText = await page.getByTestId("move-status").textContent();
    const okGhost = await page.getByTestId("tt-ghost").evaluate((el) => !el.classList.contains("clash"));
    check("phase5: dragging to a free slot shows it as free", okGhost && okText.startsWith("Free:"), okText);
    await page.mouse.up();
    await page.waitForTimeout(250);
    const moved = await where(lecture);
    check(
      "phase5: dropping on a free slot moves and pins the lecture",
      moved.day === free.day && moved.start === free.start && moved.pinned,
      `${JSON.stringify(moved)}; ${await page.getByTestId("move-status").textContent()}`,
    );
    check("phase5: a hand move does not mark the timetable out of date", !(await page.getByTestId("tt-stale").isVisible().catch(() => false)));

    const other = sessions.find((id) => id !== lecture && id !== target && !all[id].pinned);
    await page.locator(`[data-testid="tt-grid"] [data-session-id="${other}"]`).click();
    await page.getByTestId("pin-toggle").click();
    const otherPinned = await where(other);
    check("phase5: Pin here pins a session in place", otherPinned.pinned);
    await shot(page, "phase5-moved-and-pinned");

    await page.getByRole("tab", { name: /Priorities/ }).click();
    const pinnedRows = await page.getByTestId("prio-pinned").count();
    check("phase5: the Priorities list shows both pins", pinnedRows === 2, `${pinnedRows} pinned rows`);
    await page.getByLabel("Room scarcity weight").fill("0");
    await page.getByLabel("Graduating year weight").fill("10");
    await page.getByRole("tab", { name: /Timetable/ }).click();
    const staleAfterWeights = await page.getByTestId("tt-stale").isVisible();
    check("phase5: changing weights marks the timetable out of date", staleAfterWeights);
    await page.getByRole("button", { name: "Regenerate timetable" }).click();
    await page.getByTestId("tt-stale").waitFor({ state: "detached" });
    await page.getByLabel("Section").selectOption("BSENG 1-A");
    const lectureAfter = await where(lecture);
    const otherAfter = await where(other);
    check(
      "phase5: after regenerating with new weights, both pinned sessions stay put",
      JSON.stringify(lectureAfter) === JSON.stringify(moved) && JSON.stringify(otherAfter) === JSON.stringify(otherPinned),
      `${JSON.stringify(lectureAfter)} / ${JSON.stringify(otherAfter)}`,
    );
    const placedAfter = await page.getByTestId("tt-placed").textContent();
    check("phase5: everything else is still placed", placedAfter === "187", `${placedAfter} placed`);

    await page.waitForTimeout(300);
    await page.reload();
    await page.getByRole("tab", { name: /Timetable/ }).click();
    await page.getByLabel("Section").selectOption("BSENG 1-A");
    const lectureReloaded = await where(lecture);
    check("phase5: pins and the moved lecture survive a reload", JSON.stringify(lectureReloaded) === JSON.stringify(moved));
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, "phase5-after-regenerate");
    check("phase5: no console errors", errors.length === 0, errors.join(" | "));
    await context.close();
  },

  async phase6(browser) {
    const { context, page, errors } = await freshPage(browser);
    const out = path.join(SHOTS, "exports");
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    await page.getByRole("tab", { name: /Setup/ }).click();
    await page.getByLabel("Term", { exact: true }).selectOption("2");
    await page.getByRole("tab", { name: /Timetable/ }).click();
    await page.getByRole("button", { name: "Generate timetable" }).click();
    await page.getByTestId("tt-status").waitFor();
    const placed = Number(await page.getByTestId("tt-placed").textContent());
    await page.getByRole("tab", { name: /Export/ }).click();

    const save = async (button, name) => {
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: button, exact: true }).click()]);
      const file = path.join(out, name ?? download.suggestedFilename());
      await download.saveAs(file);
      return file;
    };
    const py = (code, ...argv) => execFileSync("python3", ["-c", code, ...argv], { encoding: "utf8" }).trim();
    const readCsv = (file) =>
      JSON.parse(py("import csv,json,sys; print(json.dumps(list(csv.reader(open(sys.argv[1], encoding='utf-8-sig', newline='')))))", file));

    const sectionsFile = await save("All sections, one file");
    const raw = readFileSync(sectionsFile);
    check("phase6: section file starts with a UTF-8 byte-order mark", raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf);
    const sectionRows = readCsv(sectionsFile);
    check(
      "phase6: all-sections CSV has a header and one row per placed session",
      sectionRows[0][0] === "Section" && sectionRows.length - 1 === placed && sectionRows.every((r) => r.length === sectionRows[0].length),
      `${sectionRows.length - 1} rows × ${sectionRows[0].length} columns, ${placed} placed`,
    );

    const lo = path.join(out, "libreoffice");
    mkdirSync(lo, { recursive: true });
    const soffice = (args) => execFileSync("soffice", ["--headless", "--norestore", `-env:UserInstallation=file://${path.join(lo, "profile")}`, ...args], { encoding: "utf8", timeout: 120_000 });
    soffice(["--infilter=CSV:44,34,76,1", "--convert-to", "xlsx", "--outdir", lo, sectionsFile]);
    const xlsx = path.join(lo, path.basename(sectionsFile).replace(/\.csv$/, ".xlsx"));
    const back = path.join(lo, "roundtrip");
    mkdirSync(back, { recursive: true });
    soffice(["--convert-to", "csv:Text - txt - csv (StarCalc):44,34,76,1", "--outdir", back, xlsx]);
    const roundTrip = readCsv(path.join(back, path.basename(xlsx).replace(/\.xlsx$/, ".csv")));
    const minutesOf = (t) => {
      const m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i.exec(t.trim());
      if (!m) return null;
      const h = (Number(m[1]) % (m[3] ? 12 : 24)) + (m[3]?.toUpperCase() === "PM" ? 12 : 0);
      return h * 60 + Number(m[2]);
    };
    const cellDiffs = [];
    sectionRows.forEach((row, i) =>
      row.forEach((cell, j) => {
        const got = roundTrip[i]?.[j];
        const same = i > 0 && (j === 2 || j === 3) ? minutesOf(cell) !== null && minutesOf(cell) === minutesOf(got ?? "") : cell === got;
        if (!same) cellDiffs.push(`${i}:${j} ${cell} → ${got}`);
      }),
    );
    const timeCells = roundTrip.slice(1).map((r) => r[2]);
    check(
      "phase6: LibreOffice Calc opens the section file and keeps every cell (times become time values)",
      roundTrip.length === sectionRows.length && cellDiffs.length === 0,
      `${roundTrip.length} rows read back from ${path.basename(xlsx)}; Start read as e.g. "${timeCells[0]}"; ${cellDiffs.slice(0, 3).join(", ")}`,
    );

    const zipFile = await save("One file per section (.zip)");
    const zipped = JSON.parse(
      py(
        "import csv,io,json,sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({n: list(csv.reader(io.StringIO(z.read(n).decode('utf-8-sig')))) for n in z.namelist()}))",
        zipFile,
      ),
    );
    const names = Object.keys(zipped);
    const zippedRows = Object.values(zipped).reduce((n, rows) => n + rows.length - 1, 0);
    const sectionCount = await page.getByLabel("Section to export").locator("option").count();
    check(
      "phase6: per-section ZIP has one valid CSV per section covering every session",
      names.length === sectionCount && names.includes("BSENG 1-A.csv") && zippedRows === placed && Object.values(zipped).every((rows) => rows[0][0] === "Section"),
      `${names.length} files for ${sectionCount} sections, ${zippedRows} rows`,
    );
    check("phase6: BSENG 1-A's file has its 20 sessions", zipped["BSENG 1-A.csv"].length - 1 === 20);

    await page.getByLabel("Room to export").selectOption({ label: "ENG Lab 1" });
    const roomFile = await save("Download room");
    const roomRows = readCsv(roomFile);
    soffice(["--infilter=CSV:44,34,76,1", "--convert-to", "xlsx", "--outdir", lo, roomFile]);
    check(
      "phase6: ENG Lab 1's CSV lists only its own bookings and converts to a spreadsheet",
      roomRows.length > 1 && roomRows.slice(1).every((r) => r[0] === "ENG Lab 1") && py("import os,sys; print(os.path.getsize(sys.argv[1]) > 0)", path.join(lo, path.basename(roomFile).replace(/\.csv$/, ".xlsx"))) === "True",
      `${roomRows.length - 1} bookings`,
    );
    const allRooms = readCsv(await save("All rooms, one file"));
    const roomsInUse = [...new Set(allRooms.slice(1).map((r) => r[0]))];
    const roomZip = await save("One file per room (.zip)");
    const roomNames = JSON.parse(py("import json,sys,zipfile; print(json.dumps(zipfile.ZipFile(sys.argv[1]).namelist()))", roomZip));
    check(
      "phase6: per-room ZIP has a file for each room in use",
      roomNames.length === roomsInUse.length && roomsInUse.every((r) => roomNames.includes(`${r}.csv`)),
      `${roomNames.length} files; rooms in use: ${roomsInUse.join(", ")}`,
    );
    check("phase6: unplaced export is disabled when nothing is unplaced", await page.getByRole("button", { name: /Unplaced sessions with reasons \(0\)/ }).isDisabled());

    const pdfPages = async (name) => {
      const file = path.join(out, name);
      await page.pdf({ path: file, preferCSSPageSize: true, printBackground: true });
      const text = readFileSync(file, "latin1");
      return (text.match(/\/Type\s*\/Page(?!s)/g) ?? []).length;
    };
    await page.getByLabel("Pages to print").selectOption("BSENG 1-A");
    const onePage = await pdfPages("print-bseng-1a.pdf");
    check("phase6: the printed BSENG 1-A grid fits on one page", onePage === 1, `${onePage} page(s)`);
    await page.emulateMedia({ media: "print" });
    const heights = await page.locator('[data-testid="print-area"] [data-testid="print-page"]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
    await page.setViewportSize({ width: 1062, height: 733 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, "phase6-print-bseng1a");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ media: null });
    check("phase6: the page content is shorter than the A4 landscape print area (733 px)", heights.length === 1 && heights[0] <= 733, `${Math.round(heights[0])} px`);

    await page.getByLabel("Pages to print").selectOption({ index: 0 });
    const allPages = await pdfPages("print-all-sections.pdf");
    check("phase6: printing all sections gives one page per section", allPages === sectionCount, `${allPages} pages for ${sectionCount} sections`);
    await page.getByRole("button", { name: "Rooms", exact: true }).click();
    const roomPages = await pdfPages("print-all-rooms.pdf");
    check("phase6: printing rooms gives one page per room in use", roomPages === roomNames.length, `${roomPages} pages, ${roomNames.length} rooms`);
    await page.getByRole("button", { name: "Sections", exact: true }).click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, "phase6-export-screen");
    writeFileSync(path.join(out, "README.txt"), "Files downloaded through the Export screen during the phase 6 live check.\n");
    check("phase6: no console errors", errors.length === 0, errors.join(" | "));
    await context.close();
  },

  async phase8(browser) {
    const { context, page, errors } = await freshPage(browser);
    await page.getByRole("tab", { name: /Data/ }).click();
    const card = page.getByTestId("alignment-conflicts");
    await card.waitFor();
    const rows = await card
      .getByTestId("alignment-conflict")
      .evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent.trim())));
    check("phase8: the Data screen lists 14 prerequisite conflicts", rows.length === 14, `${rows.length} rows`);
    const byCohort = {};
    for (const [program, year] of rows) {
      const key = `${program.split(" ")[0]} ${year}`;
      byCohort[key] = (byCohort[key] ?? 0) + 1;
    }
    const cohorts = Object.entries(byCohort).sort().map(([k, n]) => `${k}: ${n}`).join(", ");
    check("phase8: 6 in BSENG Year 2, 6 in BSMFG Year 2, 2 in BSENR Year 2", cohorts === "BSENG Year 2: 6, BSMFG Year 2: 6, BSENR Year 2: 2", cohorts);
    check(
      "phase8: each conflict shows both course codes and terms",
      rows.every(([, , course, prerequisite]) => /^\S+ Term \d$/.test(course) && /^\S+ Term \d$/.test(prerequisite)),
      rows.map((r) => `${r[2]} needs ${r[3]}`).join("; "),
    );
    check(
      "phase8: BSENG Year 2 ENG202 Term 1 needs ENG201 Term 1",
      rows.some(([program, year, course, prerequisite]) => program.startsWith("BSENG ") && year === "Year 2" && course === "ENG202 Term 1" && prerequisite === "ENG201 Term 1"),
    );
    const intro = await card.locator(".card-head p").textContent();
    check("phase8: the card says 15 courses moved term", /\b15 courses moved term\b/.test(intro ?? ""), intro ?? "");
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: path.join(SHOTS, "phase8-alignment-conflicts.png") });
    check("phase8: no console errors", errors.length === 0, errors.join(" | "));
    await context.close();
  },

  async phase9(browser) {
    const { context, page, errors } = await freshPage(browser);
    await page.getByRole("tab", { name: /Setup/ }).click();
    const sessionCount = () => page.getByTestId("section-count-BSENG 1-A").textContent();
    const twoGroups = await sessionCount();
    await page.getByLabel("Lab cap").fill("40");
    const oneGroup = await sessionCount();
    await page.getByLabel("Lab cap").fill("24");
    check(
      "phase9: a 40-student section's lab splits into 2 groups at a lab cap of 24 and stays whole at 40",
      twoGroups === "BSENG 1-A: 18 sessions" && oneGroup === "BSENG 1-A: 17 sessions",
      `${twoGroups} / ${oneGroup}`,
    );

    await page.getByRole("tab", { name: /Data/ }).click();
    const card = page.getByTestId("registrar");
    await card.getByTestId("registrar-input").setInputFiles(path.join(ROOT, "src/data/registrar-sample.xlsx"));
    await card.getByTestId("registrar-added").waitFor();
    const stats = await card
      .locator(".stat")
      .evaluateAll((els) => els.map((e) => `${e.querySelector(".stat-value").textContent} ${e.querySelector(".stat-label").textContent}`));
    const expected = [
      "12 section rows",
      "2 abolished, skipped",
      "11 of 11 meetings on the period grid",
      "9 active undergraduate sections",
      "3 off-term sections",
      "0 over the cap at 10% overflow",
    ];
    check("phase9: the sample registrar file reads as 12 rows, 2 abolished, 11 of 11 meetings on the grid, 9 undergraduate, 3 off-term, 0 over the cap", JSON.stringify(stats) === JSON.stringify(expected), stats.join("; "));
    const added = await card.getByTestId("registrar-added").textContent();
    const notAdded = await card.locator("li").count();
    check("phase9: 2 of 3 off-term sections join the Term 1 plan, and the other 1 is listed", added.startsWith("2 of 3 off-term sections are in the Term 1 plan.") && notAdded === 1, `${added} (${notAdded} listed)`);
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: path.join(SHOTS, "phase9-registrar-card.png") });

    await page.waitForTimeout(300);
    await page.reload();
    await page.getByRole("tab", { name: /Data/ }).click();
    const kept = await page.getByTestId("registrar-added").textContent();
    check("phase9: the registrar file survives a reload", kept === added, kept);

    await page.getByRole("tab", { name: /Timetable/ }).click();
    await page.getByRole("button", { name: "Generate timetable" }).click();
    await page.getByTestId("tt-status").waitFor();
    const placed = await page.getByTestId("tt-placed").textContent();
    const unplaced = await page.getByTestId("tt-unplaced-count").textContent();
    check("phase9: Term 1 with the sample off-term sections finishes", Number(placed) > 0 && unplaced !== null, `${placed} placed, ${unplaced} unplaced`);
    await page.getByLabel("Section").selectOption("ENG102 E01");
    const offTerm = await page.locator('[data-testid="tt-grid"] [data-testid="tt-session"]').count();
    check("phase9: off-term section ENG102 E01 is on the grid", offTerm >= 1, `${offTerm} sessions`);
    await page.getByLabel("Section").selectOption("BSENG 2-A");
    const overlaps = await overlappingBoxes(page);
    check("phase9: BSENG 2-A's grid, with its lab groups, has no overlapping boxes", overlaps.length === 0, overlaps.join(", "));
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, "phase9-bseng2a-lab-groups");
    check("phase9: no console errors", errors.length === 0, errors.join(" | "));
    await context.close();
  },

  async phase11(browser) {
    const { context, page, errors } = await freshPage(browser);
    await page.getByRole("tab", { name: /Setup/ }).click();
    await page.getByLabel("BSENG year 2 enrollment").fill("15");
    await page.getByRole("tab", { name: /Priorities/ }).click();
    const setWeight = async (label, id, value) => {
      await page.getByLabel(`${label} weight`).fill(String(value));
      await page.getByTestId(`weight-${id}`).filter({ hasText: new RegExp(`^${value}$`) }).waitFor();
    };
    for (const [label, id] of [
      ["Room scarcity", "scarcity"],
      ["Coupled courses", "coupled"],
      ["Long block", "longBlock"],
      ["Graduating year", "graduating"],
      ["Bottleneck course", "bottleneck"],
      ["Many sections", "manySections"],
    ]) {
      await setWeight(label, id, 0);
    }
    await setWeight("Enrollment", "enrollment", 10);
    await page.getByTestId("prio-row").first().waitFor();
    const leads = await page.getByTestId("prio-row").evaluateAll((rows) =>
      rows
        .filter((r) => !r.classList.contains("rides-along"))
        .map((r) => ({
          id: r.dataset.sessionId,
          students: Number(r.dataset.students),
          score: Number(r.querySelector('[data-testid="prio-score"]')?.textContent ?? 0),
        })),
    );
    const sizes = [...new Set(leads.map((r) => r.students))];
    check("phase11: Setup enrollment creates more than one section size", sizes.length > 1, sizes.join(", "));
    let sorted = true;
    for (let i = 1; i < leads.length; i++) {
      if (leads[i - 1].students < leads[i].students) sorted = false;
    }
    check(
      "phase11: raise the Enrollment slider and full sections move up the Priorities list",
      sorted && leads[0].students === Math.max(...leads.map((r) => r.students)),
      leads.slice(0, 6).map((r) => `${r.students}`).join(", "),
    );
    await setWeight("Enrollment", "enrollment", 0);
    const zeroed = await page.getByTestId("prio-row").evaluateAll((rows) =>
      rows.map((r) => Number(r.querySelector('[data-testid="prio-score"]')?.textContent ?? -1)),
    );
    check("phase11: with every weight at 0, scores drop to 0", zeroed.every((s) => s === 0));
    await shot(page, "phase11-enrollment");
    check("phase11: no console errors", errors.length === 0, errors.join(" | "));
    await context.close();
  },
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox"] });
try {
  const selected = phase === "all" ? Object.keys(phases) : phase.split(",");
  for (const name of selected) {
    if (!phases[name]) throw new Error(`Unknown phase ${name}`);
    await phases[name](browser);
  }
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} live checks passed. Screenshots: ${SHOTS}`);
process.exit(failed.length > 0 ? 1 : 0);
