declare module "disposable-email-domains" {
  const domains: string[];
  export = domains;
}

declare module "mailchecker" {
  export function isValid(email: string): boolean;
}
