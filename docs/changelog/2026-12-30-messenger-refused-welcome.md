# Messenger keeps a refused welcome out of Retry

The floating chat, roster and promo panel treated every missing receipt as
a lost response. They could submit the same rejected welcome or unreachable
conversation again, even after the Hub recorded the refusal in shared storage.

The send operation now retains verified refusals with the original text and
checks the stored decision before an older tab can overwrite it. A welcome
already delivered gets its own explanation. Temporary failures keep the
original request ID for a safe retry. No local refusal counts as a receipt.

The dock sync law exercises reload, stale tabs, an eventual receipt and
temporary failures. PlayerMessageButton and promoStatusPanel tests exercise
the other two consumers. No player messages or balances change in these tests.

A refused message in the floating chat now has Remove. Taking away Retry had
left it with nothing: the words stayed, and matched every later send of the
same text in that conversation, a thumbs up included. Remove clears the local
copy and sends nothing. An unknown outcome keeps its request and Retry.
`tests/components/dockRefusedMessageCanBeRemoved.test.tsx` presses the button.
