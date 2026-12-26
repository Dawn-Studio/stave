import type { ReactNode } from "react"
import { cn } from "cn"

/** The app's mark: five bars, like a voice level. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden className={className}>
      <path d="M0 7h2.5v6H0zM4.4 3.5h2.5v13H4.4zM8.75 0h2.5v20h-2.5zM13.1 4.5h2.5v11h-2.5zM17.5 7.5H20v5h-2.5z" />
    </svg>
  )
}

/** Large blurred marks behind a title, as on the Dawn Studio site. */
function Ambient() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-1 overflow-hidden text-(--ambient,transparent)">
      <Mark className="absolute -top-14 left-[16%] size-36 rotate-[24deg] blur-[11px]" />
      <Mark className="absolute top-10 left-[46%] size-28 -rotate-[38deg] blur-[13px]" />
      <Mark className="absolute -top-12 left-[76%] size-44 rotate-[62deg] blur-[16px]" />
    </div>
  )
}

export function Header({ children }: { children: ReactNode }) {
  return <header className="drag relative isolate flex h-28 shrink-0 items-end gap-3 overflow-hidden border-b px-6 pb-5 short:h-[88px] short:pb-3"><Ambient />{children}</header>
}

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <Header>
      <h1 className="title text-[36px] leading-[44px]">{title}</h1>
      <div className="no-drag ml-auto flex h-11 items-center gap-2">{children}</div>
    </Header>
  )
}

/** A heading in its own column with the content next to it, stacked when the window is narrow. */
export function Section({ title, className, children }: { title: string; className?: string; children: ReactNode }) {
  return (
    <section className={cn("@container py-4", className)}>
      <div className="grid gap-x-8 @xl:grid-cols-[136px_minmax(0,1fr)]">
        <h2 className="py-3 font-heading text-base leading-6 font-bold text-balance">{title}</h2>
        <div className="min-w-0">{children}</div>
      </div>
    </section>
  )
}

/** A label followed by its value in an inset cell. */
export function Chip({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex max-w-full items-center gap-1.5 rounded-sm bg-secondary p-0.5 pl-1.5 text-xs leading-4 font-medium whitespace-nowrap text-secondary-foreground", className)}>
      <span className="truncate">{label}</span>
      <span className="rounded-xs bg-background px-1.5 py-0.5 tabular-nums">{children}</span>
    </span>
  )
}

export function Bullet() {
  return (
    <span aria-hidden className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-secondary">
      <span className="size-[5px] rotate-45 bg-ring" />
    </span>
  )
}
