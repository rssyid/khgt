const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const calendar = require("../public/khgt-calendar.js");

const REPO_ROOT = path.resolve(__dirname, "..");
const DB_PATH = path.join(REPO_ROOT, "api", "kalender.db");
const CALENDAR_JS_PATH = path.join(REPO_ROOT, "public", "khgt-calendar.js");

const EXPECTED_FIELDS = [
    "gregorian_date_iso",
    "gregorian_year",
    "gregorian_month",
    "gregorian_day",
    "hijri_year",
    "hijri_month",
    "hijri_month_num",
    "hijri_day",
    "weekday_name_id",
    "event_name",
];

function loadAllDbRows() {
    const pyScript = `
import json, sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
conn.row_factory = sqlite3.Row
rows = [dict(r) for r in conn.execute("""
    SELECT
        gregorian_date_iso,
        gregorian_year,
        gregorian_month,
        gregorian_day,
        hijri_year,
        hijri_month,
        hijri_month_num,
        hijri_day,
        weekday_name_id,
        event_name
    FROM kalender_harian
    ORDER BY gregorian_date_iso ASC
""")]
conn.close()
sys.stdout.write(json.dumps(rows, ensure_ascii=False))
`;
    const stdout = execFileSync("python3", ["-c", pyScript, DB_PATH], {
        encoding: "utf-8",
        maxBuffer: 32 * 1024 * 1024,
    });
    return JSON.parse(stdout);
}

test("UMD exports MIN_DATE, MAX_DATE, getDateByIso in Node and browser global", () => {
    assert.equal(calendar.MIN_DATE, "2025-06-26");
    assert.equal(calendar.MAX_DATE, "2070-02-11");
    assert.equal(typeof calendar.getDateByIso, "function");

    const source = fs.readFileSync(CALENDAR_JS_PATH, "utf-8");
    const sizeBytes = Buffer.byteLength(source, "utf-8");
    assert.ok(sizeBytes <= 4096, `Expected compact bundle <= 4096 bytes, got ${sizeBytes}`);

    const browserSandbox = {};
    browserSandbox.globalThis = browserSandbox;
    browserSandbox.window = browserSandbox;
    vm.runInNewContext(source, browserSandbox);

    assert.ok(browserSandbox.KHGTCalendar, "Browser global KHGTCalendar should be attached");
    assert.equal(browserSandbox.KHGTCalendar.MIN_DATE, "2025-06-26");
    assert.equal(browserSandbox.KHGTCalendar.MAX_DATE, "2070-02-11");
    assert.deepStrictEqual(
        { ...browserSandbox.KHGTCalendar.getDateByIso("2025-06-26") },
        calendar.getDateByIso("2025-06-26")
    );
});

test("matches 100% of all 16,302 rows in api/kalender.db across all 10 fields", () => {
    const dbRows = loadAllDbRows();
    assert.equal(dbRows.length, 16302);
    assert.equal(dbRows[0].gregorian_date_iso, calendar.MIN_DATE);
    assert.equal(dbRows[dbRows.length - 1].gregorian_date_iso, calendar.MAX_DATE);

    const expectedKeySet = EXPECTED_FIELDS.slice().sort();

    for (let i = 0; i < dbRows.length; i += 1) {
        const expected = dbRows[i];
        const actual = calendar.getDateByIso(expected.gregorian_date_iso);
        assert.notEqual(
            actual,
            null,
            `Row ${i} (${expected.gregorian_date_iso}) unexpectedly returned null`
        );
        assert.deepStrictEqual(
            Object.keys(actual).sort(),
            expectedKeySet,
            `Unexpected keys for ${expected.gregorian_date_iso}`
        );
        assert.deepStrictEqual(
            actual,
            expected,
            `Mismatch at row ${i} (${expected.gregorian_date_iso})`
        );
    }
});

test("preserves Sunday as Ahad, leap days, and 30-row trailing weekday shift", () => {
    const firstSunday = calendar.getDateByIso("2025-06-29");
    assert.equal(firstSunday.weekday_name_id, "Ahad");
    assert.equal(firstSunday.event_name, null);

    const leapDay = calendar.getDateByIso("2028-02-29");
    assert.notEqual(leapDay, null);
    assert.equal(leapDay.gregorian_date_iso, "2028-02-29");
    assert.equal(leapDay.gregorian_month, 2);
    assert.equal(leapDay.gregorian_day, 29);

    const beforeShift = calendar.getDateByIso("2070-01-12");
    assert.equal(beforeShift.weekday_name_id, "Ahad");

    const shiftStart = calendar.getDateByIso("2070-01-13");
    assert.equal(shiftStart.weekday_name_id, "Selasa");

    const shiftEnd = calendar.getDateByIso("2070-02-11");
    assert.equal(shiftEnd.weekday_name_id, "Rabu");
    assert.equal(shiftEnd.hijri_year, 1492);
    assert.equal(shiftEnd.hijri_month, "Zulhijah");
    assert.equal(shiftEnd.hijri_month_num, 12);
    assert.equal(shiftEnd.hijri_day, 30);
    assert.equal(shiftEnd.event_name, null);
});

test("returns null for out-of-range, invalid format, impossible dates, and non-strings", () => {
    const invalidInputs = [
        "2025-06-25",
        "2070-02-12",
        "2000-01-01",
        "2099-12-31",
        "",
        "invalid",
        "2026-02-30",
        "2026-02-29",
        "2026-04-31",
        "2026-00-10",
        "2026-13-01",
        "2026-01-00",
        "0025-06-26",
        "2025-6-26",
        " 2025-06-26 ",
        "2025/06/26",
        "2025-06-26T00:00:00Z",
        null,
        undefined,
        20250626,
        {},
        [],
    ];

    for (const input of invalidInputs) {
        assert.equal(
            calendar.getDateByIso(input),
            null,
            `Expected null for invalid input: ${JSON.stringify(input)}`
        );
    }
});
