/** Adapted from shadcn/ui under the MIT License; see docs/third_party_licenses.md. */
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { type Button, buttonVariants } from "#/ui/primitives/button";

export function Pagination({
  className,
  ...props
}: React.ComponentProps<"nav">): React.ReactElement {
  return (
    <nav
      aria-label="分页"
      className={cn("mx-auto flex w-full justify-center", className)}
      data-slot="pagination"
      {...props}
    />
  );
}

export function PaginationContent({
  className,
  ...props
}: React.ComponentProps<"ul">): React.ReactElement {
  return (
    <ul
      className={cn("flex flex-row items-center gap-1", className)}
      data-slot="pagination-content"
      {...props}
    />
  );
}

export function PaginationItem({ ...props }: React.ComponentProps<"li">): React.ReactElement {
  return <li data-slot="pagination-item" {...props} />;
}

type PaginationControlProps = {
  size?: React.ComponentProps<typeof Button>["size"];
} & useRender.ComponentProps<"a">;

function PaginationControl({
  className,
  size = "default",
  render,
  ...props
}: PaginationControlProps): React.ReactElement {
  const defaultProps = {
    className: render ? className : cn(buttonVariants({ size, variant: "tertiary" }), className),
    "data-slot": "pagination-control",
  };

  return useRender({
    defaultTagName: "a",
    props: mergeProps<"a">(defaultProps, props),
    render,
  });
}

export function PaginationPrevious({
  className,
  ...props
}: PaginationControlProps): React.ReactElement {
  return (
    <PaginationControl
      aria-label="上一页"
      className={cn("max-sm:aspect-square max-sm:p-0", className)}
      {...props}
    >
      <ChevronLeftIcon className="sm:-ms-1" />
      <span className="max-sm:hidden">上一页</span>
    </PaginationControl>
  );
}

export function PaginationNext({
  className,
  ...props
}: PaginationControlProps): React.ReactElement {
  return (
    <PaginationControl
      aria-label="下一页"
      className={cn("max-sm:aspect-square max-sm:p-0", className)}
      {...props}
    >
      <span className="max-sm:hidden">下一页</span>
      <ChevronRightIcon className="sm:-me-1" />
    </PaginationControl>
  );
}
