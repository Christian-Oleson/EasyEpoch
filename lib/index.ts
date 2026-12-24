import * as dateUtil from './date-util';
import { MonthData, MonthTracker } from './date-util';
import { createTemplate } from './template';

type EasyEpochEvent = 'submit' | 'close';
type EasyEpochTheme = 'light' | 'dark' | Record<string, string>;

interface EasyEpochLocale {
  // 12 month names, January..December
  months?: string[];
  // 7 full day names, Sunday..Saturday (used in the day-of-week header)
  days?: string[];
  // 7 short day names, Sun..Sat (used as calendar table column headers)
  daysShort?: string[];
  // Button labels
  ok?: string;
  cancel?: string;
  // Tooltip titles for the icon/action buttons (mouse-hover and the default
  // accessible name when no separate aria-label is given).
  selectDateTitle?: string;
  selectTimeTitle?: string;
  okTitle?: string;
  cancelTitle?: string;
  previousMonthTitle?: string;
  nextMonthTitle?: string;
  // Accessible name for the dialog as a whole, announced to screen readers
  // when the picker opens.
  dialogLabel?: string;
}

type ResolvedLocale = Required<EasyEpochLocale>;

const defaultLocale: ResolvedLocale = {
  months: [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ],
  days: [
    'Sunday', 'Monday', 'Tuesday', 'Wednesday',
    'Thursday', 'Friday', 'Saturday',
  ],
  daysShort: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  ok: 'OK',
  cancel: 'Cancel',
  selectDateTitle: 'Select date from calendar!',
  selectTimeTitle: 'Select time',
  okTitle: 'OK',
  cancelTitle: 'Cancel',
  previousMonthTitle: 'Previous month',
  nextMonthTitle: 'Next month',
  dialogLabel: 'Date picker',
};

interface EasyEpochOpts {
  zIndex?: number;
  compactMode?: boolean;
  disableTimeSection?: boolean;
  selectedDate?: Date;
  theme?: EasyEpochTheme;
  minDate?: Date;
  maxDate?: Date;
  showSeconds?: boolean;
  locale?: EasyEpochLocale;
}

const validListeners = [
  'submit',
  'close',
] as const;

type HandlerFunction = (...args: unknown[]) => void;
interface EventHandlers {
  [key: string]: HandlerFunction[];
}

// The picker markup is built once per page and then cloned per instance, which
// is cheaper than rebuilding it for every picker.
let templateWrapper: HTMLElement | null = null;

function getTemplateWrapper(): HTMLElement {
  return templateWrapper || (templateWrapper = createTemplate(document));
}

// Open pickers, oldest first. Only the most recently opened one reacts to the
// keyboard, so a single Escape never closes more than one.
let openPickers: EasyEpoch[] = [];
// Key events a picker has already acted on. Closing the topmost picker makes
// the one below it topmost while the same event is still being dispatched.
const handledKeys = new WeakSet<Event>();

// The focused element, looking through open shadow roots.
function deepActiveElement(doc: Document): Element | null {
  let active = doc.activeElement;
  while (active && active.shadowRoot && active.shadowRoot.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

// Reject anything that isn't a valid Date up front. An invalid date otherwise
// surfaces as an obscure crash mid-render, and an invalid bound compares false
// against everything, silently disabling the limit. The tag check (rather than
// instanceof) accepts dates created in another frame.
function assertValidDate(value: unknown, name: string): void {
  const isDate = Object.prototype.toString.call(value) === '[object Date]';
  if (!isDate || isNaN((value as Date).getTime())) {
    throw new TypeError('EasyEpoch: ' + name + ' must be a valid Date!');
  }
}

// Optional dates may be omitted (undefined, or null from JavaScript). Anything
// else, including other falsy values such as '', has to be a real date.
function assertOptionalDate(value: unknown, name: string): void {
  if (value !== undefined && value !== null) assertValidDate(value, name);
}

// Selection captured by open() so that cancelling can put it back.
interface SelectionSnapshot {
  date: Date;
  hours: number;
  minutes: number;
  seconds: number;
}

class EasyEpoch {
  selectedDate: Date;
  $easyEpoch: HTMLElement;
  readableDate: string;
  _eventHandlers: EventHandlers;
  _validOnListeners = validListeners;

  private opts: EasyEpochOpts;
  private $: (sel: string) => HTMLElement;
  private $$: (sel: string) => NodeListOf<HTMLElement>;
  private $easyepoch: HTMLElement;
  private $easyepochWrapper: HTMLElement;
  private $trs: HTMLElement[];
  private $tds: HTMLElement[];
  private $lastRow: HTMLElement;
  private $headerMonthAndYear: HTMLElement;
  private $monthAndYear: HTMLElement;
  private $date: HTMLElement;
  private $day: HTMLElement;
  private $time: HTMLElement;
  private $timeInput: HTMLInputElement;
  private $timeSectionIcon: HTMLElement;
  private $cancel: HTMLElement;
  private $ok: HTMLButtonElement;
  private $displayDateElements: HTMLElement[];
  private $activeCell: HTMLElement | null;
  private $timeSection: HTMLElement;
  private $timeDisplay: HTMLElement;
  private $calenderIcon: HTMLElement;
  private $calenderSection: HTMLElement;
  private monthTracker: MonthTracker;
  private timeSectionDisabled: boolean;
  private showSeconds: boolean;
  // Selectable range as integer day keys (see dayKey). Comparing integers
  // lets render() range-check 31 cells without allocating a Date per cell.
  private minKey?: number;
  private maxKey?: number;
  // Layout of the month currently on screen: the cell index holding the 1st
  // and the number of days. Together they make day -> cell an O(1) index
  // lookup instead of a 42-cell text scan.
  private firstDayOffset = 0;
  private daysInMonth = 0;
  // Time state as 24h components. The display string and selectedDate are
  // derived from these instead of being parsed back out of the DOM.
  private hours = 12;
  private minutes = 0;
  private seconds = 0;
  private timeText = '12:00 PM';
  private locale: ResolvedLocale;
  private previouslyFocused: HTMLElement | null = null;
  private selectionOnOpen: SelectionSnapshot | null = null;
  private destroyed = false;
  // Document the picker is mounted in; differs from the global one in iframes.
  private doc: Document;
  // True from an Enter press while open until the next fresh key press.
  private enterHeld = false;
  // The last mouse press began inside the picker box, not on the overlay.
  private pressedInside = false;

  constructor(arg1?: HTMLElement | string | EasyEpochOpts, arg2?: EasyEpochOpts) {
    let el: HTMLElement | undefined = undefined;
    let opts: EasyEpochOpts | undefined = arg2;

    if (typeof arg1 === 'string') {
      const element = <HTMLElement> document.querySelector(arg1);
      if (element !== null) {
        el = element;
      } else {
        throw new Error('Invalid selector passed to EasyEpoch!');
      }
    } else if (arg1 === null) {
      // Typically a failed getElementById/querySelector. Same treatment as a
      // selector that matches nothing, not a silent mount on <body>.
      throw new Error('Invalid element passed to EasyEpoch!');
    } else if (arg1 && (arg1 as Node).nodeType === 1) {
      // nodeType rather than instanceof, so elements from another frame work.
      el = arg1 as HTMLElement;
    } else if (typeof arg1 === 'object') {
      opts = arg1 as EasyEpochOpts;
    }

    if (!el) {
      el = <HTMLElement> document.querySelector('body');
    }

    if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
      // e.g. <svg>: the picker's HTML would be inserted but never rendered.
      throw new Error('EasyEpoch can only be mounted on an HTML element!');
    }

    if (!opts) {
      opts = {};
    }

    // Validate before touching the DOM so a throw leaves nothing behind.
    assertOptionalDate(opts.selectedDate, 'selectedDate');
    assertOptionalDate(opts.minDate, 'minDate');
    assertOptionalDate(opts.maxDate, 'maxDate');

    this.selectedDate = new Date();
    this.monthTracker = dateUtil.createMonthTracker();
    const wrapper = this.injectTemplate(el);
    this.init(wrapper, opts);
    this.initListeners();

    this._eventHandlers = {};
  }

  // We use $, $$ as helper method to conviently select
  // element we need for easyepoch.
  // Also, Limit the query to the wrapper class to avoid
  // selecting elements on the other instance.
  initElMethod(el: HTMLElement) {
    this.$ = (sel: string) => el.querySelector(sel) as HTMLElement;
    this.$$ = (sel: string) => el.querySelectorAll(sel);
  }

  init(wrapper: HTMLElement, opts: EasyEpochOpts) {
    this.$easyepochWrapper = wrapper;
    this.initElMethod(wrapper);

    const { $, $$ } = this;
    this.$easyepoch = $('.easyepoch-date-picker');
    this.$trs = Array.from($$('.easyepoch-calender tbody tr'));
    this.$tds = Array.from($$('.easyepoch-calender tbody td'));
    this.$lastRow = this.$trs[this.$trs.length - 1];
    this.$headerMonthAndYear = $('.easyepoch-month-and-year');
    this.$monthAndYear = $('.easyepoch-selected-date');
    this.$date = $('.easyepoch-date');
    this.$day = $('.easyepoch-day-header');
    this.$time = $('.easyepoch-time');
    this.$timeInput = $('.easyepoch-time-section input') as HTMLInputElement;
    this.$timeSection = $('.easyepoch-time-section');
    this.$timeSectionIcon = $('.easyepoch-icon-time');
    this.$timeDisplay = this.$time;
    this.$calenderIcon = $('.easyepoch-icon-calender');
    this.$calenderSection = $('.easyepoch-calender-section');
    this.$cancel = $('.easyepoch-cancel-btn');
    this.$ok = $('.easyepoch-ok-btn') as HTMLButtonElement;

    this.$displayDateElements = [
      this.$day,
      this.$headerMonthAndYear,
      this.$date
    ];

    this.$activeCell = null;

    this.$time.classList.add('easyepoch-fade');

    opts = opts || {};
    this.opts = opts;

    this.timeSectionDisabled = false;
    this.showSeconds = opts.showSeconds === true;
    this.minKey = opts.minDate ? EasyEpoch.dayKey(opts.minDate) : undefined;
    this.maxKey = opts.maxDate ? EasyEpoch.dayKey(opts.maxDate) : undefined;
    // Locale must be set before the first render so updateDateComponents can
    // read this.locale.months / this.locale.days when laying out the header.
    this.locale = this.resolveLocale(opts.locale);
    this.applyLocaleStrings();

    if (this.showSeconds) {
      this.$timeInput.setAttribute('step', '1');
      this.$timeInput.value = '12:00:00';
    }

    // reset() renders the month of the initial date itself, so rendering
    // "now" first would just be thrown away.
    this.reset(opts.selectedDate || new Date());

    if (opts.zIndex !== undefined) {
      this.$easyepochWrapper.style.zIndex = opts.zIndex.toString();
    }

    if (opts.disableTimeSection) {
      this.disableTimeSection();
    }

    if (opts.compactMode) {
      this.compactMode();
    }

    this.setTheme(opts.theme || 'dark');
  }

  // Collapse a calendar day to an integer that orders the same way dates do
  // (year * 10000 + month * 100 + day). Only used for comparisons.
  private static dayKey(y: number | Date, m?: number, d?: number): number {
    if (y instanceof Date) {
      return y.getFullYear() * 10000 + y.getMonth() * 100 + y.getDate();
    }
    return y * 10000 + (m as number) * 100 + (d as number);
  }

  private resolveLocale(input?: EasyEpochLocale): ResolvedLocale {
    // Build the merged locale explicitly rather than spreading. The spread
    // approach would let `{ months: undefined }` blow away the default and
    // leave updateDateComponents/updateSelectedDate indexing into undefined.
    // We accept a per-field override only if it's a non-undefined value of
    // the right shape; otherwise we keep the default.
    const validArr = (v: unknown, length: number): string[] | undefined => {
      if (!Array.isArray(v) || v.length !== length) return undefined;
      // All entries must be strings; one bad entry would surface as undefined later.
      for (let i = 0; i < length; i++) {
        if (typeof v[i] !== 'string') return undefined;
      }
      return v as string[];
    };
    const validStr = (v: unknown): string | undefined =>
      typeof v === 'string' && v.length > 0 ? v : undefined;

    const i = input || {};
    const months = validArr(i.months, 12) ?? defaultLocale.months;
    const days = validArr(i.days, 7) ?? defaultLocale.days;
    const daysShort = validArr(i.daysShort, 7) ?? defaultLocale.daysShort;
    const ok = validStr(i.ok) ?? defaultLocale.ok;
    const cancel = validStr(i.cancel) ?? defaultLocale.cancel;

    // Mirror label -> title when the user provides only the label, so tooltips
    // don't revert to English on hover.
    const okTitle = validStr(i.okTitle) ?? (validStr(i.ok) !== undefined ? ok : defaultLocale.okTitle);
    const cancelTitle = validStr(i.cancelTitle) ?? (validStr(i.cancel) !== undefined ? cancel : defaultLocale.cancelTitle);
    const selectDateTitle = validStr(i.selectDateTitle) ?? defaultLocale.selectDateTitle;
    const selectTimeTitle = validStr(i.selectTimeTitle) ?? defaultLocale.selectTimeTitle;
    const previousMonthTitle = validStr(i.previousMonthTitle) ?? defaultLocale.previousMonthTitle;
    const nextMonthTitle = validStr(i.nextMonthTitle) ?? defaultLocale.nextMonthTitle;
    const dialogLabel = validStr(i.dialogLabel) ?? defaultLocale.dialogLabel;

    return {
      months, days, daysShort,
      ok, cancel,
      selectDateTitle, selectTimeTitle, okTitle, cancelTitle,
      previousMonthTitle, nextMonthTitle, dialogLabel,
    };
  }

  private applyLocaleStrings() {
    const { locale } = this;
    // Calendar table column headers: 7 <th> in the <thead>.
    const ths = this.$$('.easyepoch-calender thead th');
    if (locale.daysShort.length === 7) {
      for (let i = 0; i < 7 && i < ths.length; i++) {
        ths[i].textContent = locale.daysShort[i];
      }
    }

    // OK / Cancel button labels and tooltips.
    this.$ok.textContent = locale.ok;
    this.$ok.setAttribute('title', locale.okTitle);
    this.$cancel.textContent = locale.cancel;
    this.$cancel.setAttribute('title', locale.cancelTitle);

    // Set both `title` (mouse hover) and `aria-label` (assistive tech) on every
    // icon button. Screen readers announce the aria-label; sighted users hover
    // for the title. Both use the same string for now.
    const setIconLabels = (sel: string, label: string) => {
      const el = this.$(sel);
      if (!el) return;
      el.setAttribute('title', label);
      el.setAttribute('aria-label', label);
    };
    setIconLabels('.easyepoch-icon-calender', locale.selectDateTitle);
    setIconLabels('.easyepoch-icon-time', locale.selectTimeTitle);
    setIconLabels('.easyepoch-icon-previous', locale.previousMonthTitle);
    setIconLabels('.easyepoch-icon-next', locale.nextMonthTitle);

    // Dialog accessible name.
    this.$easyepochWrapper.setAttribute('aria-label', locale.dialogLabel);
  }

  private isDateOutOfRange(year: number, month: number, day: number): boolean {
    const { minKey, maxKey } = this;
    if (minKey === undefined && maxKey === undefined) return false;
    const key = EasyEpoch.dayKey(year, month, day);
    return (minKey !== undefined && key < minKey) || (maxKey !== undefined && key > maxKey);
  }

  // Reset by selecting current date.
  reset(newDate?: Date) {
    assertOptionalDate(newDate, 'date');
    const date = newDate || new Date();
    this.applySelection(date, date.getHours(), date.getMinutes(), this.showSeconds ? date.getSeconds() : 0);

    // A programmatic reset while open is the new baseline for Cancel.
    if (this.selectionOnOpen) this.selectionOnOpen = this.snapshotSelection();
  }

  // Make `date` the selection and show its month. The cell is only highlighted
  // when it is selectable; an out-of-range date stays un-submittable.
  private applySelection(date: Date, hours: number, minutes: number, seconds: number) {
    this.render(dateUtil.scrapeMonth(date, this.monthTracker));
    this.setTime(hours, minutes, seconds);
    this.setSelectedDay(date.getFullYear(), date.getMonth(), date.getDate());

    const $td = this.findElementWithDate(date.getDate().toString());
    if ($td && $td.dataset.disabled === undefined) {
      this.selectDateElement($td);
    }
  }

  private snapshotSelection(): SelectionSnapshot {
    const { selectedDate, hours, minutes, seconds } = this;
    // Copied: selectedDate is public, so callers may mutate it in place.
    return { date: new Date(selectedDate.getTime()), hours, minutes, seconds };
  }

  // Single writer for the requested time: keeps the 24h components and the
  // <input type="time"> value in sync. The display text follows from the
  // resulting date, so callers must update the selection next. syncInput
  // is false when the change originated from the input itself, so we don't
  // write a value back into a control the user is mid-way through editing.
  private setTime(hours: number, minutes: number, seconds: number, syncInput: boolean = true) {
    this.hours = hours;
    this.minutes = minutes;
    this.seconds = seconds;
    if (syncInput) {
      this.$timeInput.value = dateUtil.formatTimeInputValue(hours, minutes, seconds, this.showSeconds);
    }
  }

  compactMode() {
    const { $date } = this;
    $date.style.display = 'none';
  }

  disableTimeSection() {
    this.timeSectionDisabled = true;
    this.$timeSectionIcon.style.display = 'none';
    this.$timeDisplay.style.display = 'none';
    this.$timeSection.style.display = 'none';
    // Leaving the time pane: undo the fade that entering it applied.
    if (!this.$calenderIcon.classList.contains('active')) {
      this.toggleDisplayFade();
    }
    // Force the calendar pane to be the visible one so the user can't be stranded
    // on a hidden time pane if disable was toggled while time was active.
    this.$calenderIcon.classList.add('active');
    this.$timeSectionIcon.classList.remove('active');
    this.$calenderSection.style.display = 'block';
    this.updateSelectedDate();
  }

  enableTimeSection() {
    this.timeSectionDisabled = false;
    this.$timeSectionIcon.style.display = '';
    this.$timeDisplay.style.display = '';
    // The time section itself stays display:none until the user clicks the time icon.
    this.updateSelectedDate();
  }

  // Runtime setters for the date range. Pass `undefined` to clear the bound.
  // Re-renders the currently displayed month so cells immediately reflect the
  // new constraint. The previously-selected cell stays selected if it's still
  // in range and on the visible month.
  setMinDate(date?: Date): void {
    assertOptionalDate(date, 'minDate');
    this.minKey = date ? EasyEpoch.dayKey(date) : undefined;
    this.refreshCalendar();
  }

  setMaxDate(date?: Date): void {
    assertOptionalDate(date, 'maxDate');
    this.maxKey = date ? EasyEpoch.dayKey(date) : undefined;
    this.refreshCalendar();
  }

  private refreshCalendar(): void {
    const cur = this.monthTracker.current;
    if (!cur) return;
    this.render(dateUtil.scrapeMonth(cur, this.monthTracker));
    this.highlightSelection();
    this.updateOkState();
  }

  // Mark the cell of the current selection active, if it is on the visible
  // month and selectable. Expects a fresh render() (which clears the previous
  // highlight) and sets everything the roving tabindex needs, so at most one
  // cell is ever tabindex=0.
  private highlightSelection(): void {
    const sel = this.selectedDate;
    if (!this.isMonthVisible(sel)) return;
    const $td = this.findElementWithDate(sel.getDate().toString());
    if ($td && $td.dataset.disabled === undefined) this.markActive($td);
  }

  private markActive($td: HTMLElement): void {
    $td.classList.add('active');
    $td.setAttribute('aria-selected', 'true');
    // Roving tabindex: only the active cell is in the tab sequence; arrow keys
    // move it from there. This is the standard ARIA grid pattern.
    $td.setAttribute('tabindex', '0');
    this.$activeCell = $td;
  }

  private isMonthVisible(date: Date): boolean {
    const view = this.monthTracker.current;
    return !!view &&
      view.getFullYear() === date.getFullYear() &&
      view.getMonth() === date.getMonth();
  }

  private isSelectionOutOfRange(): boolean {
    const d = this.selectedDate;
    return this.isDateOutOfRange(d.getFullYear(), d.getMonth(), d.getDate());
  }

  // The time field is blank or half-typed, so there is no time to submit.
  private isTimeIncomplete(): boolean {
    return !this.timeSectionDisabled && this.$timeInput.value === '';
  }

  private canSubmit(): boolean {
    return !this.isSelectionOutOfRange() && !this.isTimeIncomplete();
  }

  private updateOkState(): void {
    this.$ok.disabled = !this.canSubmit();
  }

  // Wire two pickers together so this picker's lower bound tracks `other`'s
  // selection. Each time `other` submits, this picker's minDate is updated to
  // the date the user just confirmed and the calendar is re-rendered. The
  // current `other.selectedDate` is applied immediately so links work even
  // when the source picker has already been used.
  linkAfter(other: EasyEpoch): this {
    other.on('submit', () => this.setMinDate(other.selectedDate));
    if (other.selectedDate) this.setMinDate(other.selectedDate);
    return this;
  }

  // Mirror of linkAfter: this picker's upper bound tracks `other`'s selection.
  linkBefore(other: EasyEpoch): this {
    other.on('submit', () => this.setMaxDate(other.selectedDate));
    if (other.selectedDate) this.setMaxDate(other.selectedDate);
    return this;
  }

  // Sugar for the from/to pattern: starts at most == ends, ends at least == starts.
  // Both ends inclusive (same-day ranges are allowed).
  static linkRange(start: EasyEpoch, end: EasyEpoch): void {
    end.linkAfter(start);
    start.linkBefore(end);
  }

  // Allowed CSS custom property name pattern: only alphanumeric, hyphens, and underscores.
  private static readonly CSS_VAR_NAME_RE = /^--[a-zA-Z0-9_-]+$/;
  // Block CSS values that could exfiltrate data via url()/image()/image-set() or
  // execute expressions (legacy IE expression()).
  private static readonly UNSAFE_CSS_VALUE_RE = /url\s*\(|image\s*\(|image-set\s*\(|expression\s*\(/i;
  // Prototype-polluting keys that must never be forwarded.
  private static readonly BANNED_KEYS: ReadonlySet<string> = new Set([
    '__proto__', 'constructor', 'prototype',
  ]);

  setTheme(theme: EasyEpochTheme) {
    const wrapper = this.$easyepochWrapper;

    // Remove existing theme classes
    wrapper.classList.remove('easyepoch-theme-light', 'easyepoch-theme-dark');

    // Clear any inline custom properties from a previous custom theme
    const style = wrapper.style;
    for (let i = style.length - 1; i >= 0; i--) {
      const prop = style[i];
      if (prop.startsWith('--easyepoch-')) {
        style.removeProperty(prop);
      }
    }

    if (theme === 'light') {
      wrapper.classList.add('easyepoch-theme-light');
    } else if (theme === 'dark') {
      wrapper.classList.add('easyepoch-theme-dark');
    } else if (typeof theme === 'object' && theme !== null) {
      for (const key of Object.keys(theme)) {
        // Guard against prototype pollution payloads
        if (EasyEpoch.BANNED_KEYS.has(key)) continue;

        const varName = key.startsWith('--') ? key : '--easyepoch-' + key;

        // Validate the CSS custom property name to prevent injection
        if (!EasyEpoch.CSS_VAR_NAME_RE.test(varName)) continue;

        const value = theme[key];
        if (typeof value !== 'string') continue;

        // Block values that could exfiltrate data or execute expressions
        if (EasyEpoch.UNSAFE_CSS_VALUE_RE.test(value)) continue;

        style.setProperty(varName, value);
      }
    }
  }

  injectTemplate(el: HTMLElement): HTMLElement {
    this.doc = el.ownerDocument;
    const importedNode = this.doc.importNode(getTemplateWrapper(), true) as HTMLElement;
    el.appendChild(importedNode);
    return importedNode;
  }

  private formatMonthAndYear(date: Date): string {
    return this.locale.months[date.getMonth()] + ' ' + date.getFullYear();
  }

  // The large header, which describes the selected date. The month switcher
  // label describes the visible month instead and belongs to render().
  updateDateComponents(date: Date) {
    const day = this.locale.days[date.getDay()];

    this.$headerMonthAndYear.textContent = this.formatMonthAndYear(date);
    this.$day.textContent = day;
    this.$date.textContent = dateUtil.getDisplayDate(date);
  }

  render(data: MonthData) {
    const { $tds, $lastRow } = this;
    const { month, date } = data;
    const renderedYear = date.getFullYear();
    const renderedMonth = date.getMonth();
    const hasRange = this.minKey !== undefined || this.maxKey !== undefined;

    // Drop the previous selection. Every cell carries tabindex="-1" from the
    // template, so only the one that was promoted to tabindex="0" needs
    // resetting - not all 42.
    const prev = this.$activeCell;
    if (prev) {
      prev.classList.remove('active');
      prev.removeAttribute('aria-selected');
      prev.setAttribute('tabindex', '-1');
      this.$activeCell = null;
    }

    let firstDayOffset = -1;
    let daysInMonth = 0;

    // One pass over the 6x7 grid writing each cell's final text + attributes.
    for (let i = 0; i < 42; i++) {
      const td = $tds[i];
      const day = month[(i / 7) | 0][i % 7];

      if (!day) {
        td.textContent = '';
        td.removeAttribute('data-disabled');
        td.setAttribute('data-empty', '');
        // Empty cells stay as gridcells (so the grid keeps its row/col
        // shape for SR navigation) but are marked aria-disabled so AT
        // doesn't announce them as selectable. We deliberately don't set
        // aria-hidden — that would make screen readers skip whole cells
        // when arrowing across the grid, breaking the row structure.
        td.setAttribute('aria-disabled', 'true');
        continue;
      }

      if (firstDayOffset < 0) firstDayOffset = i;
      daysInMonth++;

      td.textContent = '' + day;
      td.removeAttribute('data-empty');
      if (hasRange && this.isDateOutOfRange(renderedYear, renderedMonth, day)) {
        td.setAttribute('data-disabled', '');
        td.setAttribute('aria-disabled', 'true');
      } else {
        td.removeAttribute('data-disabled');
        td.removeAttribute('aria-disabled');
      }
    }

    this.firstDayOffset = firstDayOffset < 0 ? 0 : firstDayOffset;
    this.daysInMonth = daysInMonth;

    // The 6th row (cells 35-41) is only needed when the month spills into
    // it; hide it otherwise to avoid a blank strip of padding.
    $lastRow.style.display = firstDayOffset + daysInMonth > 35 ? 'table-row' : 'none';

    this.$monthAndYear.textContent = this.formatMonthAndYear(date);
  }

  updateSelectedDate(el?: HTMLElement) {
    if (el) {
      // A cell belongs to the visible month.
      const view = this.monthTracker.current || this.selectedDate;
      const day = parseInt((el.textContent || '').trim(), 10) || 1;
      this.setSelectedDay(view.getFullYear(), view.getMonth(), day);
    } else {
      // Only the time changed: keep the selected day, whatever month is shown.
      const d = this.selectedDate;
      this.setSelectedDay(d.getFullYear(), d.getMonth(), d.getDate());
    }
  }

  // Single writer for the selection: combines a calendar day with the time
  // state and refreshes everything derived from it.
  private setSelectedDay(year: number, month: number, day: number) {
    const withTime = !this.timeSectionDisabled;
    const date = withTime
      ? new Date(year, month, day, this.hours, this.minutes, this.seconds)
      : new Date(year, month, day);
    this.selectedDate = date;

    // Taken from the date, not the requested time: the two differ when the
    // time is skipped by a daylight saving change on that day.
    if (withTime) {
      this.timeText = dateUtil.formatTime(date.getHours(), date.getMinutes(), date.getSeconds(), this.showSeconds);
      this.$time.textContent = this.timeText;
    }

    let readable = dateUtil.getDisplayDate(date) + ' ' + this.formatMonthAndYear(date);
    if (withTime) readable += ' ' + this.timeText;
    this.readableDate = readable;

    this.updateDateComponents(date);
    this.updateOkState();
  }

  selectDateElement(el: HTMLElement, moveFocus: boolean = true) {
    if (this.$activeCell) {
      this.$activeCell.classList.remove('active');
      this.$activeCell.removeAttribute('aria-selected');
      this.$activeCell.setAttribute('tabindex', '-1');
    }
    this.markActive(el);
    this.updateSelectedDate(el);

    // When the picker is open, follow the active cell with focus so keyboard
    // nav lands on the new cell (and screen readers announce it). Skipped when
    // closed so init/reset doesn't steal focus from the page.
    if (moveFocus && this.$easyepochWrapper.classList.contains('active') &&
        typeof el.focus === 'function') {
      el.focus();
    }
  }

  // Cell for a day-of-month in the rendered month, by index arithmetic. With
  // returnLastIfNotFound, a day past the end of the month yields the last
  // day's cell (used when navigating e.g. from the 31st into a 30-day month).
  findElementWithDate(date: string, returnLastIfNotFound: boolean = false) {
    const { $tds, firstDayOffset, daysInMonth } = this;
    const day = parseInt(date, 10);
    if (day >= 1 && day <= daysInMonth) {
      return $tds[firstDayOffset + day - 1];
    }
    return returnLastIfNotFound && daysInMonth > 0
      ? $tds[firstDayOffset + daysInMonth - 1]
      : undefined;
  }

  handleIconButtonClick(el: HTMLElement) {
    const cls = el.classList;

    if (cls.contains('easyepoch-icon-calender')) {
      // Already on the calendar pane: nothing to switch (and toggling the
      // fade again would wrongly grey out the date header).
      if (cls.contains('active')) return;
      this.$calenderSection.style.display = 'block';
      this.$timeSection.style.display = 'none';
      this.$timeSectionIcon.classList.remove('active');
      cls.add('active');
      this.toggleDisplayFade();
      // Put back a time that was cleared but not replaced; it would otherwise
      // keep OK disabled for no visible reason.
      if (this.isTimeIncomplete()) {
        this.setTime(this.hours, this.minutes, this.seconds);
        this.updateOkState();
      }
      return;
    }

    if (cls.contains('easyepoch-icon-time')) {
      if (cls.contains('active')) return;
      this.$timeSection.style.display = 'block';
      this.$calenderSection.style.display = 'none';
      this.$calenderIcon.classList.remove('active');
      cls.add('active');
      this.toggleDisplayFade();
      return;
    }

    if (cls.contains('easyepoch-icon-next')) {
      this.render(dateUtil.scrapeNextMonth(this.monthTracker));
    } else if (cls.contains('easyepoch-icon-previous')) {
      this.render(dateUtil.scrapePreviousMonth(this.monthTracker));
    }

    // Carry the selected day-of-month over (clamped to the new month's length).
    // If that day is out of range the selection stays where it was. Focus stays
    // on the button so it can be pressed repeatedly.
    const $dateTd = this.findElementWithDate(this.selectedDate.getDate().toString(), true);
    if ($dateTd && $dateTd.dataset.disabled === undefined) {
      this.selectDateElement($dateTd, false);
    } else {
      this.highlightSelection();
    }
  }

  initListeners() {
    const {
      $easyepoch, $timeInput,
      $ok, $cancel, $easyepochWrapper
    } = this;

    $easyepoch.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const tagName = target.tagName.toLowerCase();

      e.stopPropagation();
      this.pressedInside = false;
      if (tagName === 'td'
          && target.dataset.empty === undefined
          && target.dataset.disabled === undefined) {
        this.selectDateElement(target);
        return;
      }

      if (tagName === 'button' &&
          target.classList.contains('easyepoch-icon')) {
        this.handleIconButtonClick(target);
        return;
      }
    });

    $timeInput.addEventListener('input', (e: Event) => {
      const value = (e.target as HTMLInputElement).value;
      if (value === '') {
        this.updateOkState();
        return;
      }

      const [hours, minutes, seconds] = dateUtil.parseTimeInput(value);
      this.setTime(hours, minutes, this.showSeconds ? seconds : 0, false);
      this.updateSelectedDate();
    });

    $ok.addEventListener('click', () => this.submit());
    $cancel.addEventListener('click', () => this.cancelClose());
    // Only a press that starts on the overlay dismisses the picker. Dragging
    // out of the box (e.g. selecting text in the time input) also ends in a
    // click on the overlay.
    $easyepochWrapper.addEventListener('mousedown', (e) => {
      this.pressedInside = e.target !== $easyepochWrapper;
    });
    $easyepochWrapper.addEventListener('click', () => {
      const dragged = this.pressedInside;
      this.pressedInside = false;
      if (!dragged) this.cancelClose();
    });

    this.doc.addEventListener('keydown', this.handleKeydown);
  }

  private submit() {
    if (!this.canSubmit()) return;
    this.close();
    this.callEvent('submit', (func) => {
      // A copy, so a handler that adjusts its date can't desync the picker.
      func(new Date(this.selectedDate.getTime()), this.readableDate);
    });
  }

  private cancelClose() {
    const before = this.selectionOnOpen;
    this.close();
    // Discard whatever was changed since open().
    if (before) {
      this.applySelection(before.date, before.hours, before.minutes, before.seconds);
    }
    this.callEvent('close', (f) => { f(); });
  }

  // Bound on construction so we have a stable reference (and `this` binding)
  // for both addEventListener and removeEventListener.
  private handleKeydown = (e: KeyboardEvent) => {
    const isOpen = this.$easyepochWrapper.classList.contains('active');

    // When Enter closes the picker and is still held down, focus is back on
    // the trigger: swallow the repeats or they would reopen the picker.
    if (!e.repeat) this.enterHeld = isOpen && e.key === 'Enter';
    if (!isOpen) {
      if (e.repeat && e.key === 'Enter' && this.enterHeld) e.preventDefault();
      return;
    }

    // Every instance registers this listener; only the topmost open picker acts.
    if (handledKeys.has(e) || !this.isTopmost()) return;
    handledKeys.add(e);

    // Tab is trapped so the modal can't be tabbed out of. We handle this BEFORE
    // the time-input bailout so the trap applies even with the input focused.
    if (e.key === 'Tab') {
      this.trapTab(e);
      return;
    }

    // Leave browser / OS shortcuts such as Alt+Left (history back) alone.
    if (e.altKey || e.ctrlKey || e.metaKey) return;

    // Escape cancels from anywhere in the dialog, including the time input.
    if (e.key === 'Escape') {
      e.preventDefault();
      this.cancelClose();
      return;
    }

    // composedPath: inside a shadow root e.target is only the shadow host.
    const target = e.composedPath()[0] as HTMLElement | undefined;

    // Don't hijack arrows while the user is editing the time input. Enter does
    // nothing there, but its default would submit a <form> around the picker.
    if (target && target.tagName === 'INPUT') {
      if (e.key === 'Enter') e.preventDefault();
      return;
    }

    switch (e.key) {
      case 'Enter':
        // Let a focused button (Cancel, next month, ...) do its own job: the
        // browser turns this keypress into a click on it.
        if (target && target.tagName === 'BUTTON' && this.$easyepochWrapper.contains(target)) return;
        e.preventDefault();
        // A repeat is left over from the key press that opened the picker.
        if (!e.repeat) this.submit();
        return;
      case 'ArrowLeft':
        e.preventDefault();
        this.shiftSelectedDateBy(this.isRtl() ? 1 : -1);
        return;
      case 'ArrowRight':
        e.preventDefault();
        this.shiftSelectedDateBy(this.isRtl() ? -1 : 1);
        return;
      case 'ArrowUp':
        e.preventDefault();
        this.shiftSelectedDateBy(-7);
        return;
      case 'ArrowDown':
        e.preventDefault();
        this.shiftSelectedDateBy(7);
        return;
      case 'PageUp':
        e.preventDefault();
        this.shiftSelectedDateBy(0, e.shiftKey ? -12 : -1);
        return;
      case 'PageDown':
        e.preventDefault();
        this.shiftSelectedDateBy(0, e.shiftKey ? 12 : 1);
        return;
      case 'Home':
        e.preventDefault();
        this.moveSelectionToDayOfMonth(1);
        return;
      case 'End':
        e.preventDefault();
        this.moveSelectionToDayOfMonth(0, true); // last day of month
        return;
    }
  };

  private isTopmost(): boolean {
    // Skip overlays the page removed without calling close() or destroy().
    openPickers = openPickers.filter((p) => p.$easyepochWrapper.isConnected);
    return openPickers[openPickers.length - 1] === this;
  }

  // In right-to-left layouts the grid is mirrored: the next day is to the left.
  private isRtl(): boolean {
    const view = this.doc.defaultView;
    return !!view && view.getComputedStyle(this.$easyepoch).direction === 'rtl';
  }

  // Focus trap for Tab / Shift+Tab. We let the browser advance focus through
  // the dialog's own focusables normally; we only intercept at the boundaries
  // so focus loops back into the modal instead of escaping to the page.
  private trapTab(e: KeyboardEvent) {
    const focusables = this.getFocusableElements();
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = deepActiveElement(this.doc);

    if (e.shiftKey && (active === first || !this.$easyepochWrapper.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !this.$easyepochWrapper.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  }

  // Returns visible, enabled focusable elements inside the dialog, in DOM order.
  // The active calendar cell participates via roving tabindex (tabindex="0");
  // the rest of the cells are tabindex="-1" and are excluded here.
  private getFocusableElements(): HTMLElement[] {
    const sel = [
      'button:not([disabled])',
      'input:not([disabled])',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',');
    const all = Array.from(this.$$(sel)) as HTMLElement[];
    return all.filter((el) => !this.isInHiddenPane(el));
  }

  // Walk up to the wrapper and return true if any ancestor has inline
  // display:none. The picker's pane toggling sets inline display so this is a
  // reliable signal in both real browsers and JSDOM (where computed layout is
  // not available, ruling out offsetParent / getComputedStyle approaches).
  private isInHiddenPane(el: HTMLElement): boolean {
    let cur: HTMLElement | null = el;
    while (cur && cur !== this.$easyepochWrapper) {
      if (cur.style && cur.style.display === 'none') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  private shiftSelectedDateBy(days: number, months: number = 0) {
    const d = this.selectedDate;
    let target: Date;
    if (months !== 0 && days === 0) {
      // Pure month nav: clamp day to target month's last day so Jan 31 + 1 month
      // lands on Feb 28/29 rather than overflowing into March.
      const targetMonth = d.getMonth() + months;
      const targetYear = d.getFullYear();
      const lastDay = new Date(targetYear, targetMonth + 1, 0).getDate();
      const day = Math.min(d.getDate(), lastDay);
      target = new Date(
        targetYear, targetMonth, day,
        d.getHours(), d.getMinutes(), d.getSeconds()
      );
    } else {
      target = new Date(
        d.getFullYear(), d.getMonth() + months, d.getDate() + days,
        d.getHours(), d.getMinutes(), d.getSeconds()
      );
    }
    this.moveSelectionTo(target);
  }

  private moveSelectionToDayOfMonth(day: number, lastDayOfMonth: boolean = false) {
    const d = this.selectedDate;
    const target = lastDayOfMonth
      // Day 0 of month+1 = last day of current month.
      ? new Date(d.getFullYear(), d.getMonth() + 1, 0, d.getHours(), d.getMinutes(), d.getSeconds())
      : new Date(d.getFullYear(), d.getMonth(), day, d.getHours(), d.getMinutes(), d.getSeconds());
    this.moveSelectionTo(target);
  }

  private moveSelectionTo(target: Date) {
    if (this.isDateOutOfRange(target.getFullYear(), target.getMonth(), target.getDate())) {
      // Refuse to move into a disabled cell - unless the selection is itself
      // out of range, where refusing would leave keyboard users stuck. Bring
      // them to the nearest selectable day instead.
      if (!this.isSelectionOutOfRange()) return;
      const key = EasyEpoch.dayKey(target);
      const bound = this.minKey !== undefined && key < this.minKey ? this.minKey : this.maxKey as number;
      target = new Date(Math.floor(bound / 10000), Math.floor(bound / 100) % 100, bound % 100);
    }

    if (!this.isMonthVisible(target)) {
      this.render(dateUtil.scrapeMonth(target, this.monthTracker));
    }

    const $el = this.findElementWithDate(target.getDate().toString());
    if (!$el) return;
    // Only reachable with contradictory bounds (minDate after maxDate).
    if ($el.dataset.disabled !== undefined) return;
    this.selectDateElement($el);
  }

  callEvent(event: EasyEpochEvent, dispatcher: (a: HandlerFunction) => void) {
    const listeners = this._eventHandlers[event] || [];
    // Report a handler's error the way the browser reports a listener's, so
    // one failing handler doesn't stop the rest (including linked pickers).
    listeners.slice().forEach((func: HandlerFunction) => {
      try {
        dispatcher(func);
      } catch (err) {
        setTimeout(() => { throw err; });
      }
    });
  }

  open() {
    if (this.destroyed) return;
    // Already open: re-running would record a cell inside the dialog as the
    // element to restore focus to.
    if (this.$easyepochWrapper.classList.contains('active')) return;

    this.selectionOnOpen = this.snapshotSelection();

    // Remember what had focus so we can restore it after close. This keeps
    // keyboard / screen-reader users where they were before the modal stole
    // focus. Skip if the active element is the body (no meaningful focus).
    let active = deepActiveElement(this.doc);
    if ((!active || active === this.doc.body) && this.doc !== document) {
      // Mounted in an iframe but opened from a control on the outer page.
      active = deepActiveElement(document);
    }
    this.previouslyFocused =
      active && active !== active.ownerDocument.body ? active as HTMLElement : null;

    this.$easyepochWrapper.classList.add('active');
    this.pressedInside = false;
    openPickers.push(this);

    // Move focus into the dialog. Prefer the active calendar cell, but only if
    // its pane is currently visible — if the user closed the picker while the
    // time pane was up, the active cell is inside a display:none subtree, and
    // focusing it leaves keyboard users with no visible focus indicator. In
    // that case (or if there's no active cell at all) fall back to the first
    // visible focusable element in the dialog, with OK as a last resort.
    let target: HTMLElement | null;
    if (this.$activeCell && !this.isInHiddenPane(this.$activeCell)) {
      target = this.$activeCell;
    } else {
      target = this.getFocusableElements()[0] || this.$ok;
    }
    if (target && typeof target.focus === 'function') {
      target.focus();
    }
  }

  // can be called by user or by click the cancel btn.
  close() {
    this.$easyepochWrapper.classList.remove('active');
    this.selectionOnOpen = null;
    openPickers = openPickers.filter((p) => p !== this);

    // Restore focus to whatever had it before open(). Wrapped in a guard so a
    // stale reference (the element was removed from the DOM in the interim)
    // doesn't throw.
    const restore = this.previouslyFocused;
    this.previouslyFocused = null;
    if (restore && restore.isConnected && typeof restore.focus === 'function') {
      restore.focus();
    }
  }

  // Tear the picker down: close it (restoring focus), detach the
  // document-level key handler, remove the overlay from the DOM and drop all
  // event handlers. Call this before discarding an instance in long-lived
  // pages (SPAs, re-created pickers) so listeners and DOM don't accumulate.
  // Safe to call more than once.
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this.$easyepochWrapper.classList.contains('active')) {
      this.close();
    }
    this.doc.removeEventListener('keydown', this.handleKeydown);

    const wrapper = this.$easyepochWrapper;
    if (wrapper.parentNode) {
      wrapper.parentNode.removeChild(wrapper);
    }

    this._eventHandlers = {};
    this.$activeCell = null;
    this.previouslyFocused = null;
  }

  on(event: EasyEpochEvent, handler: HandlerFunction) {
    const { _validOnListeners, _eventHandlers } = this;
    if (!_validOnListeners.includes(event)) {
      throw new Error('Not a valid event!');
    }

    _eventHandlers[event] = _eventHandlers[event] || [];
    _eventHandlers[event].push(handler);
  }

  toggleDisplayFade() {
    this.$time.classList.toggle('easyepoch-fade');
    this.$displayDateElements.forEach($el => {
      $el.classList.toggle('easyepoch-fade');
    });
  }
}

export = EasyEpoch;
