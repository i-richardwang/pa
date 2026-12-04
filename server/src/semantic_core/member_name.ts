export function memberShortName(member: string): string {
  return member.slice(member.lastIndexOf(".") + 1);
}

export function memberViewName(member: string): string | undefined {
  const separator = member.indexOf(".");
  return separator < 0 ? undefined : member.slice(0, separator);
}
