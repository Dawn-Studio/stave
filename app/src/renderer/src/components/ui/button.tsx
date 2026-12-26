import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

// The look follows the Dawn Studio site: a fill with two soft glows and a bottom edge, or a flat fill.
const buttonVariants = cva(
  "relative inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap outline-offset-2 outline-ring transition-colors duration-100 ease-linear focus-visible:outline-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: [
          "isolate overflow-hidden border-b border-(--edge,transparent) bg-primary pt-px font-semibold text-primary-foreground hover:bg-primary-hover active:border-transparent",
          "before:absolute before:-top-12 before:-right-10 before:-z-1 before:size-24 before:rounded-full before:bg-(--glow,transparent) before:opacity-60 before:mix-blend-plus-lighter before:blur-[28px]",
          "after:absolute after:-bottom-8 after:-left-6 after:-z-1 after:size-14 after:rounded-full after:bg-(--glow,transparent) after:opacity-60 after:mix-blend-plus-lighter after:blur-[18px]",
        ],
        destructive: "bg-destructive font-semibold text-white hover:bg-destructive/90 dark:text-black",
        outline: "bg-secondary text-secondary-foreground hover:bg-accent hover:text-accent-foreground active:bg-background",
        ghost: "text-muted-foreground hover:bg-secondary hover:text-foreground",
      },
      size: {
        default: "h-9 px-4 py-2",
        xs: "h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5",
        lg: "h-10 rounded-md px-6 has-[>svg]:px-4",
        icon: "size-9",
        "icon-xs": "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

/** The inset cell at the end of a main button, with an icon in it. */
function ButtonCell({ children }: { children: React.ReactNode }) {
  return <span aria-hidden className="-mr-1.5 flex size-5 items-center justify-center rounded-sm bg-primary-foreground text-primary [&_svg]:!size-3 [&_svg]:stroke-[2.5]">{children}</span>
}

export { Button, ButtonCell }
