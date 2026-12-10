import type { LoginResponse } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { Link } from "react-router";
import { z } from "zod";
import type { SignOutReason } from "@/api/client";
import { crm } from "@/api/crm";
import { PublicPage } from "@/components/public/public-page";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

const SignIn = z.object({
  companySlug: z.string().trim().max(80),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter an email like name@example.com.")),
  password: z.string().min(8, "Passwords have at least 8 characters.").max(256),
});

const NOTICE: Record<SignOutReason, string> = {
  expired: "Your sign-in ended, or your account changed. Please sign in again.",
  reused: "For your safety you were signed out: this sign-in was used somewhere else. Please sign in again.",
};

export function LoginScreen({ notice, onSignedIn }: { notice: SignOutReason | null; onSignedIn: (res: LoginResponse) => void }) {
  const form = useForm<z.input<typeof SignIn>, unknown, z.output<typeof SignIn>>({ resolver: zodResolver(SignIn), defaultValues: { companySlug: "", email: "", password: "" } });
  const { errors } = form.formState;
  const login = useMutation({
    mutationFn: ({ companySlug, email, password }: z.output<typeof SignIn>) => crm.auth.login({ email, password, ...(companySlug ? { companySlug } : {}) }),
    onSuccess: onSignedIn,
    // Keep the email, clear the password.
    onError: () => form.resetField("password"),
  });
  return (
    <PublicPage title="Sign in" description="For the team. Customers can book without an account.">
      {notice && !login.error ? (
        <p role="status" className="rounded-xl bg-accent-soft px-3.5 py-2.5 text-sm">
          {NOTICE[notice]}
        </p>
      ) : null}
      <form noValidate onSubmit={form.handleSubmit((v) => login.mutate(v))} className="grid gap-4">
        {login.error ? (
          <p role="alert" className="rounded-xl bg-primary px-3.5 py-2.5 text-sm text-primary-foreground">
            {login.error.message}
          </p>
        ) : null}
        <FieldGroup>
          <Field data-invalid={Boolean(errors.email)}>
            <FieldLabel htmlFor="login-email">Email</FieldLabel>
            <Input id="login-email" type="email" autoComplete="username" spellCheck={false} aria-invalid={Boolean(errors.email)} {...form.register("email")} />
            <FieldError errors={[errors.email]} />
          </Field>
          <Field data-invalid={Boolean(errors.password)}>
            <FieldLabel htmlFor="login-password">Password</FieldLabel>
            <Input id="login-password" type="password" autoComplete="current-password" aria-invalid={Boolean(errors.password)} {...form.register("password")} />
            <FieldError errors={[errors.password]} />
          </Field>
          <Field>
            <FieldLabel htmlFor="login-company">Company code (only if you were given one)</FieldLabel>
            <Input id="login-company" autoComplete="organization" spellCheck={false} {...form.register("companySlug")} />
          </Field>
        </FieldGroup>
        <Button type="submit" disabled={login.isPending}>
          {login.isPending ? "Signing in…" : "Sign in"}
        </Button>
      </form>
      <p className="text-sm text-muted-foreground">
        Want a cleaning?{" "}
        <Link to="/book" className="font-medium text-foreground underline underline-offset-4">
          Book one here
        </Link>
      </p>
    </PublicPage>
  );
}
