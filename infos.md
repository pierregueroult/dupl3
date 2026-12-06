# dupl3 — Project Vision

## What is dupl3?

dupl3 is a modern personal finance and accounting application designed to provide individuals with complete visibility, understanding and control over their financial lives.

The name is inspired by double-entry bookkeeping, which forms the foundation of the application.

The project initially serves as a personal tool, built around the needs of its creator, with the long-term ambition of becoming a commercially viable, independent personal finance product.

Unlike traditional budgeting applications that simply categorize bank transactions, dupl3 aims to provide a genuine accounting foundation while hiding accounting complexity behind an intuitive, modern and enjoyable user experience.

Users should not need to understand debits, credits or accounting principles to manage their money correctly.

## Product objectives

dupl3 should eventually allow users to:

- Manage multiple bank accounts, savings accounts, cash accounts and investment accounts.
- Record, import, categorize and reconcile financial transactions.
- Track income, expenses and transfers between accounts.
- Understand where their money comes from and where it goes.
- Create budgets and monitor spending against financial goals.
- Track recurring expenses, subscriptions and upcoming payments.
- Manage loans, debts and repayment schedules.
- Monitor assets, liabilities and overall net worth.
- Forecast future cash flow and financial situations.
- Explore historical financial data through meaningful visualizations.
- Automate repetitive financial management tasks.
- Import and export their financial data without vendor lock-in.
- Eventually synchronize their accounts with banking providers.

The application should progressively evolve from a personal accounting tool into a comprehensive personal financial management platform.

## Product philosophy

dupl3 should be:

- **Accurate:** financial correctness is non-negotiable.
- **Simple:** sophisticated accounting concepts should remain invisible unless the user wants to explore them.
- **Transparent:** users should understand how every balance and financial indicator is calculated.
- **Private:** financial data belongs to the user.
- **Fast:** interactions should feel immediate and responsive.
- **Beautiful:** the interface should be modern, minimalistic and carefully designed.
- **Flexible:** the application should accommodate different financial situations without forcing users into a rigid budgeting methodology.
- **Enjoyable:** both using and developing the application should be enjoyable.

The product should favor clarity over information density, meaningful insights over decorative dashboards, and user control over opaque automation.

## Accounting foundation

The financial core must rely on double-entry bookkeeping.

Every financial movement must be represented by balanced accounting entries. Transfers between accounts must not be incorrectly treated as income or expenses.

The accounting model should support assets, liabilities, income, expenses and equity, allowing the application to represent a user's actual financial position rather than simply displaying bank balances.

Financial calculations must be exact, deterministic and auditable.

Monetary amounts must never rely on floating-point arithmetic. Currency precision, rounding rules and financial invariants must be explicit.

Posted accounting entries should be immutable, with corrections represented through appropriate adjustment or reversal entries.

PostgreSQL is the authoritative source of financial records.

## Technical vision

dupl3 is also an engineering playground.

The project deliberately explores interesting technologies and programming paradigms rather than exclusively choosing conventional enterprise solutions.

The intended technology stack is:

- Effect TypeScript for application logic, typed errors, dependency management and effectful computations.
- Effect UI for the frontend and its functional application architecture.
- GnuCOBOL for deterministic financial computations and accounting-related algorithms.
- PostgreSQL for reliable transactional persistence.
- Bun for the TypeScript runtime and development environment, subject to compatibility.

COBOL is an intentional part of the project's identity. It should have meaningful financial responsibilities rather than being included as a novelty.

The combination of modern functional programming and traditional financial computing is part of what makes dupl3 interesting to build.

However, technological experimentation must not compromise financial correctness, security or the usability of the product.

## Architecture philosophy

Start simple.

dupl3 should initially be a modular monolith with clear boundaries between business logic, persistence, financial computations and presentation.

Prefer composition, explicit contracts and small focused modules.

The architecture should support future growth without implementing distributed systems prematurely.

Avoid unnecessary tooling, frameworks, abstraction layers and infrastructure.

Do not introduce microservices, message brokers, distributed caches, complex deployment platforms or additional databases unless an actual requirement justifies them.

Use the capabilities of the existing technology stack before introducing new dependencies.

A simple working implementation is preferable to an elaborate architecture that solves hypothetical problems.

## Commercial ambition

Although dupl3 begins as a personal project, it should not be architecturally limited to a single user.

The long-term objective is to make the application commercially viable, potentially through a SaaS subscription model.

The application should progressively support:

- Independent user accounts.
- Isolated financial workspaces.
- Shared household and family finances.
- Secure authentication and authorization.
- Data portability.
- Subscription-based features.
- Scalable deployment.
- Privacy and regulatory compliance.

These requirements should influence foundational decisions, especially data ownership and security boundaries, but should not result in premature implementation of commercial features.

Commercialization is a future milestone, not an immediate requirement.

## Initial scope

The first usable version should focus on a small but complete personal accounting experience:

1. Create and manage financial accounts.
2. Record income, expenses and transfers.
3. Maintain a balanced accounting journal.
4. Display accurate account balances.
5. Categorize transactions.
6. Import bank transactions from CSV files.
7. Display a basic financial overview.
8. Export financial data.

Build complete vertical features rather than implementing every architectural layer in isolation.

The application should become useful as early as possible and evolve through real-world usage.

## Engineering expectations

When contributing to dupl3:

- Understand the business requirement before implementing it.
- Verify library APIs against actual documentation and installed versions.
- Favor explicit and readable code.
- Test financial invariants thoroughly.
- Keep dependencies minimal.
- Preserve clear module boundaries.
- Avoid speculative abstractions.
- Do not silently replace intentionally selected technologies.
- Communicate technical limitations and trade-offs.
- Challenge unnecessary complexity.
- Do not implement future features without a concrete requirement.

The goal is not to build the most sophisticated architecture possible. The goal is to build a reliable, distinctive and genuinely useful financial application while enjoying the engineering process.

**Build something useful today, without preventing it from becoming something bigger tomorrow.**
