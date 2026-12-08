import { setToken } from "../api.ts"
import { AppRoute } from "../routes.ts"
import { Effect, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Command, Component, Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { ui } from "../ui.ts"

const Nav = Router.navigable(AppRoute)

const AuthResult = Schema.Struct({
  user: Schema.Struct({ id: Schema.String, email: Schema.String }),
  token: Schema.String
})

const LoginMessage = UiSchema.TaggedEnum({
  UpdatedEmail: { email: Schema.String },
  UpdatedPassword: { password: Schema.String },
  ToggledMode: {},
  SubmittedForm: {},
  SucceededAuth: { token: Schema.String },
  FailedAuth: { reason: Schema.String }
})

class DoAuth extends Command.Service<DoAuth>()("auth/DoAuth", {
  args: {
    email: Schema.String,
    password: Schema.String,
    mode: Schema.Literals(["login", "register"])
  },
  success: LoginMessage
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const raw = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api"))
      )
      return ({ email, password, mode }: { email: string; password: string; mode: "login" | "register" }) =>
        HttpClientRequest.post(mode === "login" ? "/auth/login" : "/auth/register").pipe(
          HttpClientRequest.bodyJsonUnsafe({ email, password }),
          raw.execute,
          Effect.flatMap((res) =>
            Effect.gen(function*() {
              if (res.status >= 400) {
                const text = yield* Effect.orElseSucceed(res.text, () => "")
                return LoginMessage.FailedAuth({ reason: text || `HTTP ${res.status}` })
              }
              const body = yield* HttpClientResponse.schemaBodyJson(AuthResult)(res)
              setToken(body.token)
              return LoginMessage.SucceededAuth({ token: body.token })
            })
          ),
          Effect.match({
            onSuccess: (message) => message,
            onFailure: () => LoginMessage.FailedAuth({ reason: "request failed" })
          })
        )
    })
  )
}

const LoginDef = Html.component({
  name: "Login",
  model: Schema.Struct({
    email: Schema.String,
    password: Schema.String,
    mode: Schema.Literals(["login", "register"]),
    error: Schema.NullOr(Schema.String)
  }),
  message: LoginMessage
}).make({
  init: () => ({ email: "", password: "", mode: "login" as const, error: null }),
  update: {
    UpdatedEmail: ($, { email }) => $.evolve({ email }),
    UpdatedPassword: ($, { password }) => $.evolve({ password }),
    ToggledMode: ($) => $.evolve({ mode: $.model.mode === "login" ? "register" : "login", error: null }),
    SubmittedForm: ($) =>
      $.run(DoAuth.make({ email: $.model.email, password: $.model.password, mode: $.model.mode })),
    SucceededAuth: ($) => $.evolve({ password: "" }).run(Nav.Index.push().pipe(Command.asNoop)),
    FailedAuth: ($, { reason }) => $.evolve({ error: reason })
  },
  view: (h, model) =>
    h.div.class("flex min-h-screen items-center justify-center px-4 py-12").children(
      h.div.class("flex w-full max-w-sm flex-col gap-6").children(
        h.div.class("flex flex-col gap-1").children(
          h.p.class("text-lg font-semibold tracking-tight text-ink").children("dupl", h.span.class("text-accent").children("3")),
          h.h1.class("text-2xl font-semibold tracking-tight text-ink").children(
            model.mode === "login" ? "Log in to your books" : "Create your account"
          ),
          h.p.class(ui.pageLead).children("Double-entry accounting for your own money.")
        ),
        h.form.class(ui.panel, "gap-5 p-6").on("submit", LoginMessage.SubmittedForm()).children(
          h.label.class(ui.label).children(
            "Email",
            h.input
              .class(ui.field)
              .attr("type", "email")
              .attr("autocomplete", "email")
              .attr("required", "true")
              .value(model.email)
              .on("input", ({ value }) => LoginMessage.UpdatedEmail({ email: value }))
          ),
          h.label.class(ui.label).children(
            "Password",
            h.input
              .class(ui.field)
              .attr("type", "password")
              .attr("autocomplete", model.mode === "login" ? "current-password" : "new-password")
              .attr("required", "true")
              .attr("minlength", "8")
              .value(model.password)
              .on("input", ({ value }) => LoginMessage.UpdatedPassword({ password: value })),
            model.mode === "register" && h.span.class("font-normal text-subtle").children("At least 8 characters.")
          ),
          model.error !== null && h.p.class(ui.errorNotice).attr("role", "alert").children(model.error),
          h.button.class(ui.primaryButton, "w-full").disabled(h.isRunning(DoAuth)).children(
            model.mode === "login" ? "Log in" : "Create account"
          )
        ),
        h.p.class("text-center text-sm text-muted").children(
          model.mode === "login" ? "No account yet? " : "Already have an account? ",
          h.button.class(ui.linkButton).attr("type", "button").on("click", LoginMessage.ToggledMode()).children(
            model.mode === "login" ? "Create one" : "Log in"
          )
        )
      )
    )
})

export const LoginPage = Component.provide(LoginDef, DoAuth.layer)
