"use client";

import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { axisTicks, count, dayLabel, usd } from "@/lib/admin/format";
import { Disclosure } from "./disclosure";

export interface DaySeries {
  /** The key in each data row. */
  key: string;
  label: string;
}

const FORMAT = { count, usd };

/**
 * Amounts per day as columns, with a legend, a tooltip and the same numbers as a table. At most three series, all in
 * one unit: a second unit is a second chart. A series keeps its place in `series`, and so its colour, on every page:
 * emails sent first, replies second.
 */
export function DayChart({
  label,
  data,
  series,
  unit = "count",
}: {
  /** What the chart shows, for screen readers: "Emails sent and replies per day". */
  label: string;
  /** One row per day; `day` is YYYY-MM-DD. */
  data: ({ day: string } & Record<string, string | number>)[];
  series: DaySeries[];
  unit?: keyof typeof FORMAT;
}) {
  const format = FORMAT[unit];
  const config: ChartConfig = Object.fromEntries(
    series.map((s, i) => [s.key, { label: s.label, color: `var(--chart-${i + 1})` }]),
  );
  const max = Math.max(0, ...data.flatMap((row) => series.map((s) => Number(row[s.key]))));
  if (max === 0)
    return (
      <p className="flex h-32 items-center justify-center text-sm text-muted-foreground">
        Nothing in this period
      </p>
    );
  const ticks = axisTicks(max, unit === "count");
  // Cents only where a line of the scale has them: $0.50 beside $1.00, but $5 beside $10.
  const cents = ticks.some((n) => !Number.isInteger(n)) ? 2 : 0;
  return (
    <figure className="flex min-w-0 flex-col gap-3">
      {series.length > 1 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-hidden>
          {series.map((s, i) => (
            <li key={s.key} className="flex items-center gap-1.5">
              <span
                className="size-2.5 rounded-[2px]"
                style={{ background: `var(--chart-${i + 1})` }}
              />
              {s.label}
            </li>
          ))}
        </ul>
      )}
      <ChartContainer
        config={config}
        className="aspect-auto h-52 w-full"
        role="img"
        aria-label={`${label}. The same numbers are in the table below.`}
      >
        <BarChart
          data={data}
          // No stop for the keyboard here: the table below has the same numbers.
          accessibilityLayer={false}
          barGap={2}
          barCategoryGap="20%"
          margin={{ top: 4, right: 0, left: 0 }}
        >
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="day"
            tickFormatter={(day: string) => dayLabel(day)}
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            minTickGap={24}
          />
          <YAxis
            ticks={ticks}
            domain={[0, ticks[ticks.length - 1]]}
            tickFormatter={(n: number) => (unit === "usd" ? `$${n.toFixed(cents)}` : count(n))}
            tickLine={false}
            axisLine={false}
            width={unit === "usd" ? 44 : 36}
          />
          <ChartTooltip
            content={
              <ChartTooltipContent
                indicator="line"
                labelFormatter={(_, payload) => dayLabel(String(payload[0]?.payload.day), true)}
                formatter={(value, name) => (
                  <>
                    <span
                      className="w-1 shrink-0 rounded-[2px]"
                      style={{ background: `var(--color-${String(name)})` }}
                    />
                    <span className="font-medium tabular-nums">{format(Number(value))}</span>
                    <span className="text-muted-foreground">{config[String(name)]?.label}</span>
                  </>
                )}
              />
            }
          />
          {series.map((s) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              fill={`var(--color-${s.key})`}
              radius={[4, 4, 0, 0]}
              maxBarSize={24}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ChartContainer>
      <Disclosure label="Show as a table">
        <div className="max-h-64 overflow-auto" tabIndex={0} role="region" aria-label={label}>
          <table className="w-full max-w-md text-left text-xs">
            <thead>
              <tr className="border-b text-muted-foreground">
                <th className="py-1 pr-3 font-medium">Day</th>
                {series.map((s) => (
                  <th key={s.key} className="py-1 pr-3 text-right font-medium">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((row) => (
                <tr key={row.day} className="border-b last:border-0">
                  <td className="py-1 pr-3">{dayLabel(row.day, true)}</td>
                  {series.map((s) => (
                    <td key={s.key} className="py-1 pr-3 text-right tabular-nums">
                      {format(Number(row[s.key]))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Disclosure>
    </figure>
  );
}
