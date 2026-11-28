/**
 * Scenes of the chart control for the look page that say more than the
 * figures: a unit and what the axes show, bars on their side with few, many
 * and too many categories and with long names, and a goal above, below and
 * among the values, with actions on the title line.
 */
import type { Json, ViewNode } from '@openappdefinition/view';
import { n } from './session.ts';
import type { Scene } from './session.ts';

type Rec = Record<string, Json>;

const WEEKS = ['Week 1', 'Week 2', 'Week 3', 'Week 4', 'Week 5', 'Week 6', 'Week 7', 'Week 8'];
const HOURS = [36, 41, 38, 44, 39, 35, 42, 40];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const chart = (key: string, props: Rec, actions: ViewNode[] = []): ViewNode =>
  n('chart', props, { key: `/cs/${key}`, events: ['select'], ...(actions.length > 0 ? { slots: { actions: [{ id: '', nodes: actions }] } } : {}) });

const weeks: Rec[] = WEEKS.map((week, i) => ({ week, hours: HOURS[i] ?? 0, overtime: Math.max(0, (HOURS[i] ?? 0) - 38) }));
const weight: Rec[] = MONTHS.map((month, i) => ({ month, kg: Math.round((82 - i * 0.6 + Math.sin(i) * 0.8) * 10) / 10 }));
const practice: Rec[] = [1, 2, 3, 3.5, 4, 5, 6, 7, 8, 9, 10].map((h, i) => ({ hours: h, score: [52, 55, 61, 58, 66, 70, 74, 73, 81, 88, 90][i] ?? 0 }));

/** A unit and what the axes show: each alone, and all together. */
export const chartWords: Scene = () => {
  const out: ViewNode[] = [
    chart('unit', { kind: 'bar', label: 'Hours worked by week', category: 'week', unit: 'hours', items: weeks, series: [{ field: 'hours', label: 'Hours' }] }),
    chart('axes', { kind: 'line', label: 'Weight through the year', category: 'month', categoryLabel: 'Month', valueLabel: 'Body weight', items: weight, series: [{ field: 'kg', label: 'Weight' }] }),
    chart('all', { kind: 'bar', label: 'Hours worked by week', category: 'week', categoryLabel: 'Week of the project', valueLabel: 'Hours worked', unit: 'hours', goal: { value: 40, label: 'Weekly target' }, items: weeks, series: [{ field: 'hours', label: 'Hours' }] }),
    chart('scatter', { kind: 'scatter', label: 'Test score against practice', category: 'hours', categoryLabel: 'Hours of practice', valueLabel: 'Test score', unit: 'points', items: practice, series: [{ field: 'score', label: 'Score' }] }),
    chart('pie', { kind: 'pie', label: 'Tickets by team', category: 'team', categoryLabel: 'Team', valueLabel: 'Tickets closed', unit: 'tickets', items: [{ team: 'North', n: 42 }, { team: 'South', n: 28 }, { team: 'Online', n: 17 }], series: [{ field: 'n', label: 'Tickets' }] }),
    chart('series-units', { kind: 'line', label: 'Distance and time per run', category: 'week', categoryLabel: 'Week', items: WEEKS.map((week, i) => ({ week, km: 5 + i * 0.5, min: 31 + i * 2 })), series: [{ field: 'km', label: 'Distance', unit: 'km' }, { field: 'min', label: 'Time', unit: 'min' }] }),
    chart('money', { kind: 'bar', label: 'Spending by month (a unit beside money is not shown)', category: 'month', format: 'currency', currency: 'USD', unit: 'dollars', valueLabel: 'Spending', items: MONTHS.slice(0, 6).map((month, i) => ({ month, usd: 1200 + i * 140 })), series: [{ field: 'usd', label: 'Spending' }] }),
    chart('long-words', { kind: 'area', label: 'Requests answered by the regional support teams', category: 'month', categoryLabel: 'Calendar month in which the requests were answered by the team', valueLabel: 'Requests answered within the promised time by every regional team together', unit: 'requests', items: MONTHS.map((month, i) => ({ month, r: 1200 + i * 90 })), series: [{ field: 'r', label: 'Requests' }] }),
  ];
  return { title: 'Chart words', root: n('grid', { columns: 2, gap: 'large' }, { key: '/cs', children: out }), tables: [] };
};

const TEAMS = ['Platform', 'Payments', 'Search', 'Mobile', 'Growth', 'Data', 'Design', 'Support', 'Security', 'Billing', 'Identity', 'Docs'];
const ranking = (count: number): Rec[] => Array.from({ length: count }, (_, i) => ({ team: i < TEAMS.length ? TEAMS[i]! : `Team ${i + 1}`, hours: Math.round(160 - i * (120 / Math.max(1, count)) - (i % 3) * 2) }));
const LONG_NAMES = ['Customer onboarding and training', 'Accounts receivable and collections for the northern region', 'IT', 'Research and development of the next generation platform', 'Facilities', 'Procurement, vendor management and contract renewals'];

/** Bars on their side: few, many and too many categories, long names, stacked, and with a goal. */
export const chartBars: Scene = () => {
  const out: ViewNode[] = [
    chart('h3', { kind: 'bar', orientation: 'horizontal', label: 'Hours volunteered, top three teams', category: 'team', unit: 'hours', items: ranking(3), series: [{ field: 'hours', label: 'Hours' }] }),
    chart('h12', { kind: 'bar', orientation: 'horizontal', label: 'Hours volunteered by team', category: 'team', categoryLabel: 'Team', valueLabel: 'Hours volunteered', unit: 'hours', items: ranking(12), series: [{ field: 'hours', label: 'Hours' }] }),
    chart('long', { kind: 'bar', orientation: 'horizontal', label: 'Budget used by department', category: 'dept', valueLabel: 'Share of budget used', format: 'percent', items: LONG_NAMES.map((dept, i) => ({ dept, used: [0.92, 0.71, 0.45, 0.88, 0.3, 0.64][i] ?? 0 })), series: [{ field: 'used', label: 'Used' }], goal: { value: 0.8, label: 'Planned' } }),
    chart('stacked', { kind: 'bar', orientation: 'horizontal', stacked: true, label: 'Tickets by channel and team', category: 'team', unit: 'tickets', goal: { value: 120, label: 'Capacity' }, items: TEAMS.slice(0, 5).map((team, i) => ({ team, mail: 40 + i * 6, chat: 30 + ((i * 13) % 25), phone: 20 + ((i * 7) % 18) })), series: [{ field: 'mail', label: 'Mail' }, { field: 'chat', label: 'Chat' }, { field: 'phone', label: 'Phone' }] }),
    chart('side', { kind: 'bar', orientation: 'horizontal', label: 'Visits by device, this year and last', category: 'device', categoryLabel: 'Device', valueLabel: 'Visits', items: [{ device: 'Phone', now: 5200, then: 4100 }, { device: 'Laptop', now: 3100, then: 3500 }, { device: 'Tablet', now: 900, then: 1200 }, { device: 'Television', now: 150, then: 60 }], series: [{ field: 'now', label: 'This year' }, { field: 'then', label: 'Last year' }] }),
    chart('h40', { kind: 'bar', orientation: 'horizontal', label: 'Hours volunteered, every team', category: 'team', unit: 'hours', items: ranking(40), series: [{ field: 'hours', label: 'Hours' }] }),
  ];
  return { title: 'Chart bars', root: n('grid', { columns: 2, gap: 'large' }, { key: '/cs', children: out }), tables: [] };
};

const exportButton = (key: string): ViewNode => n('button', { label: 'Export', icon: 'download', iconOnly: true }, { key, events: ['press'] });

/** A goal above every value, below every value and among them, on each kind that takes one, and beside actions. */
export const chartGoals: Scene = () => {
  const out: ViewNode[] = [
    chart('above', { kind: 'bar', label: 'Goal above every bar', category: 'week', unit: 'hours', goal: { value: 60, label: 'Stretch goal' }, items: weeks, series: [{ field: 'hours', label: 'Hours' }] }),
    chart('below', { kind: 'bar', label: 'Goal below every bar', category: 'week', unit: 'hours', goal: { value: 20, label: 'Minimum' }, items: weeks, series: [{ field: 'hours', label: 'Hours' }] }),
    chart('among', { kind: 'line', label: 'Goal among the points', category: 'week', valueLabel: 'Hours worked', unit: 'hours', goal: { value: 40, label: 'Weekly target' }, items: weeks, series: [{ field: 'hours', label: 'Hours' }] }),
    chart('actions', { kind: 'bar', label: 'Sales by quarter, with an action', category: 'q', format: 'currency', currency: 'USD', goal: { value: 50000, label: 'Quarterly target' }, items: [{ q: 'Q1', north: 42000, south: 31000 }, { q: 'Q2', north: 46000, south: 29000 }, { q: 'Q3', north: 51000, south: 34000 }, { q: 'Q4', north: 58000, south: 38000 }], series: [{ field: 'north', label: 'North' }, { field: 'south', label: 'South' }] }, [exportButton('/cs/actions/slots/actions[]')]),
    chart('stacked', { kind: 'area', stacked: true, label: 'A stacked area against its goal', category: 'month', unit: 'visits', goal: { value: 9000, label: 'Monthly goal' }, items: MONTHS.slice(0, 8).map((month, i) => ({ month, web: 3200 + i * 300, mobile: 1800 + i * 450 })), series: [{ field: 'web', label: 'Web' }, { field: 'mobile', label: 'Mobile' }] }),
    chart('unnamed', { kind: 'bar', label: 'A goal without a label', category: 'week', goal: { value: 39 }, items: weeks, series: [{ field: 'hours', label: 'Hours' }] }),
  ];
  return { title: 'Chart goals', root: n('grid', { columns: 2, gap: 'large' }, { key: '/cs', children: out }), tables: [] };
};

export const CHART_SCENES: Record<string, Scene> = { chartWords, chartBars, chartGoals };
