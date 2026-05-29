# animus-subject-argocd-applications

Argo CD application subject backend for Animus.

## Install

```bash
animus plugin install launchapp-dev/animus-subject-argocd-applications --signature-policy strict
```

## Configuration

Required environment:

- `ARGOCD_SERVER_URL`
- `ARGOCD_TOKEN`

Optional environment:

- `ARGOCD_WEB_URL` defaults to `ARGOCD_SERVER_URL`.
- `ARGOCD_PROJECT` filters application API calls by project.
- `ARGOCD_SELECTOR` applies a Kubernetes label selector to list calls.
- `ARGOCD_APP_NAMESPACE` supports Argo CD installations with applications in any namespace.
- `ARGOCD_QUERY` applies a local text query to list calls.

## Subject Kind

This plugin serves `argocd.application` subjects. Subject ids are shaped as:

```text
argocd.application:checkout-api
```

The plugin lists and reads Argo CD applications. `subject/update` accepts
`patch.custom.action: "sync"` and forwards `patch.custom.sync` as the sync
request body. Application sync state, health, operation state, destination,
sources, resources, history, summary, labels, and annotations are preserved in
`custom`.
