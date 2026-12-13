# Classroom Scheduler

A browser app that turns a curriculum file into a one-term timetable and shows why each course got its slot. Priority rules are visible and adjustable. Scheduling runs in the browser. Nothing is uploaded.

Built with Grok Build.

## What you can do

- Load a curriculum CSV. A sample file is included.
- Choose the term, section sizes, room list, and weekly time grid.
- Adjust how the scheduler weighs room scarcity, long labs, paired lectures, and enrollment.
- Generate a timetable, pin meetings, and move them by hand.
- Import a registrar workbook to add off-term sections.
- Export the timetable as CSV or a printable grid.

## Run it

```bash
npm install
npm run dev
```

The dev server listens at http://127.0.0.1:5173.

## Sample data

- `src/data/sample-curriculum.csv` is an invented curriculum. It covers three undergraduate programs (`BSENG`, `BSMFG`, `BSENR`) and three graduate programs (`MSENG`, `MSENG-O`, `DENG`). Course codes, titles, and departments are samples.
- `src/data/registrar-sample.xlsx` is an invented registrar workbook in the column layout the importer expects. Degree codes `ENG`, `MFG`, and `ENR` map to `BSENG`, `BSMFG`, and `BSENR`. `GE` takes its program from the curriculum row. Section codes that start with `E` are off-term sections.

Replace either file with your own data of the same shape. Saved setups stay in this browser under the localStorage key `open-classroom-scheduler:v1`.

## Tests and production build

```bash
npm test
npm run build
```

## License

[MIT](LICENSE). Copyright Gawayne Escalona.
