# CEDI TRACKER

A personal budgeting app in Ghana cedis (GH₵). Plan from the money you have, track what you spend, save and invest, and see what's left, month by month.

**Live app:** https://ikuivi.github.io/cedi-tracker/

## What it does

- **Starts with your money.** Set how much you're budgeting with for each month. Every month keeps its own amount, so changing one never changes another.
- **Estimated vs actual.** See your planned budget, what has actually gone out, what's left of the budget, and how much of your money isn't budgeted yet.
- **Where your money went.** A donut chart splits the month into spending, savings, investments and money not used yet.
- **Money in by source.** Salary, investment returns, gifts received and other income, plus money you're still expecting.
- **Budget vs actual per category.** Categories are grouped as spending, savings or investments, with per-month budget changes and the option to skip a category for a month.
- **Year view.** Monthly stacked chart of money out with money in marked, a yearly split, and a month-by-month table.
- **Works offline and installs on a phone.** Open the link and choose *Add to Home Screen*.
- **Your data stays on your device.** Everything is saved in your browser. Use *More → Export backup* to keep a copy or move it to another device.

## Built with

Plain HTML, CSS and JavaScript. No frameworks, no build step, no server. Hosted on GitHub Pages.

## Background

CEDI TRACKER started as an Excel workbook: a 12-sheet monthly structure, SUMIFS-driven category breakdowns, budget-vs-actual comparisons and a year overview. This web version carries the same idea into an app anyone can open in a browser.

## Files

| File | Purpose |
|---|---|
| `index.html` | Page structure |
| `style.css` | Layout, colours, light and dark mode |
| `app.js` | Budget logic, charts and saving |
| `manifest.json`, `icon.svg`, `sw.js` | Install-to-home-screen and offline support |
