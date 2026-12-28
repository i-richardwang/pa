import { createFileRoute } from "@tanstack/react-router";
import { chatRoute } from "./-chat";
export const Route = createFileRoute("/_app/chat/$sessionId")({ ...chatRoute });
