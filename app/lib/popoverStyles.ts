// The look shared by everything that floats above the page: menus, the station
// list and hover cards. Change it here, not where a component is used.

export const popoverClass =
  'rounded-2xl border border-border/60 bg-popover/95 text-popover-foreground shadow-2xl backdrop-blur-xl data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2'

export const menuItemClass =
  'relative flex cursor-default select-none items-center gap-2 rounded-lg px-2 py-1.5 text-xs outline-none transition-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50'

export const menuLabelClass =
  'px-2 pb-1 pt-2 text-2xs font-medium uppercase tracking-wider text-muted-foreground'
