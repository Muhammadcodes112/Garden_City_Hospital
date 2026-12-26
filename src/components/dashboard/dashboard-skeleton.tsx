import { Skeleton } from "@/components/ui/skeleton";

/** Step 41: the dashboard's shape while it loads: header, one band of four figures, two columns. */
export function DashboardSkeleton() {
  return (
    <div className="mx-auto max-w-[1400px] space-y-4">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-[95px] w-full rounded-[10px]" />
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)]">
        <Skeleton className="h-[420px] rounded-[10px]" />
        <Skeleton className="h-[260px] rounded-[10px]" />
      </div>
    </div>
  );
}
