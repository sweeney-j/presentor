# Presentor

A live presentation environment for delivering technical demos where interactive web applications sit directly alongside narrative presentation content.

## Language

**Deck**:
An ordered presentation authored to tell a story or deliver a technical demo.
_Avoid_: Presentation, slideshow

**Scene**:
A single top-level stop in a Deck, whether narrative content, a live application view, or a combination of both.
_Avoid_: Slide, page

**Step**:
A single forward or backward progression beat in a Deck that drives transitions—such as triggering Scene animations, interacting with a Session via the Bridge, or advancing from one Scene to the next.
_Avoid_: Fragment, sub-slide, click

**Bookmark**:
A named checkpoint at a specific Step in a Scene that the presenter can jump directly to, snapping straight to that point's state without playing intermediate animations.
_Avoid_: Anchor, marker, chapter

**Preflight**:
The mandatory startup verification phase that runs setup scripts, launches Target App processes, and confirms every Session is healthy before allowing a Deck to be presented.
_Avoid_: Bootstrap, warmup, init

**Stage**:
The presenter viewport that frames the active Scene and arbitrates between navigating the Deck and interacting with a live application.
_Avoid_: Player, canvas, viewer

**Target App**:
An external web application being demonstrated live inside the Stage.
_Avoid_: Project, site, embed

**Session**:
A named, persistent instance of a Target App kept alive across Scenes so its state and prior interactions carry forward throughout a Deck.
_Avoid_: Iframe, tab, instance

**Bridge**:
An optional communication channel inside a Target App that lets a Deck trigger internal application behavior beyond URL navigation.
_Avoid_: SDK, plugin, hook

