/** Says that an action went through, for the moment it takes to read. */
export function Receipt({ children }: { children?: string | null }) {
  return (
    <div role="status" className="text-2xs text-inverse">
      {children && (
        <p className="rounded-md bg-surface-inverse px-2.5 py-1 text-center leading-4">
          {children}
        </p>
      )}
    </div>
  );
}
