# Mount HTML Scenes into a single continuous Stage DOM

Decks are authored as plain HTML and JavaScript so presenters have unrestricted control over custom transitions and layout, without being locked into Markdown templates or a UI framework DSL. Rather than navigating between separate `.html` documents—which would tear down JavaScript transition state and reload persistent Target App Sessions—Presentor mounts Scene HTML files into a single continuous Stage DOM around persistent `<presentor-session>` elements.
