
import mongoose from "mongoose";

// Connect to MongoDB Atlas
const connectDB = async () => {
    try {
        await mongoose.connect(process.env.MONGO_URI);

        console.log("MongoDB connected successfully");

    } catch (error) {
        console.error("MongoDB connection failed:", error.message);

        // Stop the server if database connection fails
        process.exit(1);
    }
};

export default connectDB;
