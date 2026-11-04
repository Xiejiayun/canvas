# Scene Boolean kernel

`@jscad__modeling@2.13.0.patch` is copied byte-for-byte from Scene commit
`3557e637b4abb9aefa6cdfc5ba236bf473efe826`. It adds cumulative work and allocation
budgets to the synchronous Boolean kernel and explicit precision rejection.
`pnpm-workspace.yaml` pins it to JSCAD 2.13.0; the lockfile records its hash.

The JSCAD MIT notice is retained in [LICENSE.jscad-modeling](LICENSE.jscad-modeling)
and the core kernel's preserved license comment for bundled distributions.
Do not install an unpatched package or remove budget checks to accept geometry.
